//! The phone trainer's review reminder: a Web Push notification when the
//! books the phone shows have 45 or more learnt moves due for review between
//! them (new moves do not count) — what Study all would review.
//!
//! The phone subscribes (its browser's push address and keys) and tells the
//! server which books it shows — its colour and favourites filters — each
//! with the moves the drill asks there (the cards on its lines). Every 15
//! minutes the server counts the cards due now across them all, each move
//! once; when the total reaches the threshold, one notification gives it
//! (the app's badge) and each book's share. Told once, then not again until
//! studied below the threshold.
//!
//! Web Push itself: the message encrypted for the phone (RFC 8291,
//! aes128gcm) and the server identified by its own key (VAPID, RFC 8292),
//! kept beside the database as `push-key`. The push service (Apple's, for
//! an iPhone) carries it without being able to read it.

use std::collections::BTreeSet;
use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use duckdb::{params, Connection};
use ring::rand::SystemRandom;
use ring::{aead, agreement, hmac, signature};
use serde::{Deserialize, Serialize};

pub const DEFAULT_THRESHOLD: i64 = 45;
/// How often the books are counted.
pub const EVERY: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// Who sends (VAPID `sub`): the project, never anyone's address.
const SUBJECT: &str = "https://github.com/specure/lpdo";

/// One subscription per phone (by its push address). No key: DuckDB's ART
/// index has trouble with a key's row updated (#244) — delete, then insert.
pub fn init(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS push_subs (
            endpoint   VARCHAR NOT NULL,  -- the push service's address for the phone
            p256dh     VARCHAR NOT NULL,  -- the phone's public key, base64url
            auth       VARCHAR NOT NULL,  -- its auth secret, base64url
            threshold  BIGINT NOT NULL,
            books      VARCHAR NOT NULL,  -- JSON: [{name, color, cards: [..]}]
            notified   VARCHAR NOT NULL,  -- JSON: the books over the threshold, told
            updated_at VARCHAR
        );",
    )?;
    Ok(())
}

// ── The subscriptions ────────────────────────────────────────────────────────

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Keys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Subscribe {
    pub endpoint: String,
    pub keys: Keys,
    pub threshold: Option<i64>,
}

/// A book the phone shows, with the moves the drill asks there (card keys).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct WatchBook {
    pub name: String,
    pub color: String,
    pub cards: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Sub {
    pub endpoint: String,
    pub keys: Keys,
    pub threshold: i64,
    pub books: Vec<WatchBook>,
    pub notified: Vec<String>,
}

fn b64(s: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s.trim().trim_end_matches('=').replace('+', "-").replace('/', "_")).context("not base64url")
}

fn load(conn: &Connection, endpoint: Option<&str>) -> Result<Vec<Sub>> {
    let mut st = conn.prepare("SELECT endpoint, p256dh, auth, threshold, books, notified FROM push_subs WHERE ? IS NULL OR endpoint = ?")?;
    let rows = st.query_map(params![endpoint, endpoint], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?))
    })?;
    let mut out = Vec::new();
    for r in rows {
        let (endpoint, p256dh, auth, threshold, books, notified) = r?;
        out.push(Sub {
            endpoint,
            keys: Keys { p256dh, auth },
            threshold,
            books: serde_json::from_str(&books).unwrap_or_default(),
            notified: serde_json::from_str(&notified).unwrap_or_default(),
        });
    }
    Ok(out)
}

fn save(conn: &Connection, s: &Sub) -> Result<()> {
    conn.execute("DELETE FROM push_subs WHERE endpoint = ?", params![s.endpoint])?;
    conn.execute(
        "INSERT INTO push_subs VALUES (?, ?, ?, ?, ?, ?, ?)",
        params![s.endpoint, s.keys.p256dh, s.keys.auth, s.threshold, serde_json::to_string(&s.books)?, serde_json::to_string(&s.notified)?, chrono::Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

/// A phone subscribed, or its keys and threshold renewed (its books kept).
pub fn subscribe(conn: &Connection, s: &Subscribe) -> Result<()> {
    let url = reqwest::Url::parse(&s.endpoint).context("the push address is not a URL")?;
    if url.scheme() != "https" { bail!("the push address is not https"); }
    if b64(&s.keys.p256dh)?.len() != 65 { bail!("the phone's push key is not a P-256 key"); }
    if b64(&s.keys.auth)?.len() != 16 { bail!("the phone's push secret is not 16 bytes"); }
    let threshold = s.threshold.unwrap_or(DEFAULT_THRESHOLD);
    if !(1..=10_000).contains(&threshold) { bail!("the threshold must be 1 to 10000"); }
    let before = load(conn, Some(&s.endpoint))?.into_iter().next();
    let keep_notified = before.as_ref().is_some_and(|b| b.threshold == threshold);
    save(conn, &Sub {
        endpoint: s.endpoint.clone(),
        keys: s.keys.clone(),
        threshold,
        books: before.as_ref().map(|b| b.books.clone()).unwrap_or_default(),
        notified: if keep_notified { before.map(|b| b.notified).unwrap_or_default() } else { Vec::new() },
    })
}

/// The books a phone shows now: those it no longer shows forgotten as told.
pub fn watch(conn: &Connection, endpoint: &str, books: Vec<WatchBook>) -> Result<()> {
    let Some(mut s) = load(conn, Some(endpoint))?.into_iter().next() else { bail!("this phone is not subscribed") };
    s.books = books;
    save(conn, &s)
}

pub fn unsubscribe(conn: &Connection, endpoint: &str) -> Result<()> {
    conn.execute("DELETE FROM push_subs WHERE endpoint = ?", params![endpoint])?;
    Ok(())
}

/// Kept in `notified` once the total was told.
const TOLD: &str = "all";

// ── What is due ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BookDue {
    pub name: String,
    pub color: String,
    pub due: usize,
}

/// The moves due across a phone's books.
#[derive(Clone, Debug, PartialEq)]
pub struct Due {
    /// Each move once, though in several books.
    pub total: usize,
    /// The books with moves due, each with its own.
    pub books: Vec<BookDue>,
}

/// A phone's learnt moves due now (a card met before, its review due); new
/// moves have no card and do not count, nor difficult ones, waiting in the
/// backlog for the Study.
pub fn due(s: &Sub, cards: &std::collections::BTreeMap<String, crate::drill::Card>, now: i64) -> Due {
    let is_due = |k: &&String| cards.get(*k).is_some_and(|c| c.due <= now && !c.hard);
    let all: BTreeSet<&String> = s.books.iter().flat_map(|b| b.cards.iter()).filter(is_due).collect();
    let books = s.books.iter().filter_map(|b| {
        let due = b.cards.iter().collect::<BTreeSet<_>>().into_iter().filter(is_due).count();
        (due > 0).then(|| BookDue { name: b.name.clone(), color: b.color.clone(), due })
    }).collect();
    Due { total: all.len(), books }
}

/// What to do for a phone: notify (the total at the threshold, not told yet),
/// and what to keep as told.
pub fn decide(due: &Due, threshold: i64, notified: &[String]) -> (bool, Vec<String>) {
    if (due.total as i64) < threshold { return (false, Vec::new()); }
    (!notified.iter().any(|k| k == TOLD), vec![TOLD.to_string()])
}

/// The notification: its text and the badge.
#[derive(Debug, Serialize)]
pub struct Message {
    pub title: String,
    pub body: String,
    /// The app's badge: the moves due in all the books.
    pub badge: usize,
    pub tag: &'static str,
}

pub fn message(due: &Due) -> Message {
    let mut books: Vec<&BookDue> = due.books.iter().collect();
    books.sort_by(|a, b| b.due.cmp(&a.due).then(a.name.cmp(&b.name)));
    let body = books.iter().map(|b| format!("{} — {}", b.name, b.due)).collect::<Vec<_>>().join("\n");
    Message { title: format!("{} moves to review", due.total), body, badge: due.total, tag: "lpdo-review" }
}

// ── Web Push ─────────────────────────────────────────────────────────────────

/// The server's VAPID key, made once and kept beside the database.
pub struct Vapid {
    pair: signature::EcdsaKeyPair,
}

pub fn key_path(db: &Path) -> std::path::PathBuf {
    db.parent().unwrap_or_else(|| Path::new(".")).join("push-key")
}

impl Vapid {
    pub fn load_or_create(db: &Path) -> Result<Vapid> {
        let rng = SystemRandom::new();
        let alg = &signature::ECDSA_P256_SHA256_FIXED_SIGNING;
        let path = key_path(db);
        let pkcs8 = match std::fs::read_to_string(&path) {
            Ok(s) if !s.trim().is_empty() => b64(&s)?,
            _ => {
                let doc = signature::EcdsaKeyPair::generate_pkcs8(alg, &rng).map_err(|_| anyhow!("could not make the push key"))?;
                std::fs::write(&path, format!("{}\n", URL_SAFE_NO_PAD.encode(doc.as_ref())))
                    .with_context(|| format!("writing the push key to {}", path.display()))?;
                doc.as_ref().to_vec()
            }
        };
        crate::auth::restrict_permissions(&path);
        let pair = signature::EcdsaKeyPair::from_pkcs8(alg, &pkcs8, &rng).map_err(|_| anyhow!("the push key in {} is not usable", path.display()))?;
        Ok(Vapid { pair })
    }

    /// The public key, base64url: the phone subscribes with it.
    pub fn public(&self) -> String {
        use signature::KeyPair as _;
        URL_SAFE_NO_PAD.encode(self.pair.public_key().as_ref())
    }

    /// `Authorization` for a push to `endpoint`: a signed token for its origin.
    pub fn authorization(&self, endpoint: &str, now_s: i64) -> Result<String> {
        let url = reqwest::Url::parse(endpoint)?;
        let aud = url.origin().ascii_serialization();
        let header = URL_SAFE_NO_PAD.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let claims = URL_SAFE_NO_PAD.encode(serde_json::json!({ "aud": aud, "exp": now_s + 12 * 3600, "sub": SUBJECT }).to_string());
        let input = format!("{header}.{claims}");
        let sig = self.pair.sign(&SystemRandom::new(), input.as_bytes()).map_err(|_| anyhow!("could not sign"))?;
        Ok(format!("vapid t={input}.{}, k={}", URL_SAFE_NO_PAD.encode(sig.as_ref()), self.public()))
    }
}

fn hmac256(key: &[u8], data: &[&[u8]]) -> [u8; 32] {
    let k = hmac::Key::new(hmac::HMAC_SHA256, key);
    let mut ctx = hmac::Context::with_key(&k);
    for d in data { ctx.update(d); }
    let mut out = [0u8; 32];
    out.copy_from_slice(ctx.sign().as_ref());
    out
}

/// RFC 8291 with the shared secret, the sender's key and the salt given: the
/// body sent (header, then the one record).
fn encrypt_with(ecdh: &[u8], as_public: &[u8], ua_public: &[u8], auth: &[u8], salt: &[u8; 16], plaintext: &[u8]) -> Result<Vec<u8>> {
    let prk_key = hmac256(auth, &[ecdh]);
    let ikm = hmac256(&prk_key, &[b"WebPush: info\0", ua_public, as_public, &[1]]);
    let prk = hmac256(salt, &[&ikm]);
    let cek = hmac256(&prk, &[b"Content-Encoding: aes128gcm\0", &[1]]);
    let nonce = hmac256(&prk, &[b"Content-Encoding: nonce\0", &[1]]);
    let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &cek[..16]).map_err(|_| anyhow!("aes key"))?);
    let mut n = [0u8; 12];
    n.copy_from_slice(&nonce[..12]);
    let mut record = plaintext.to_vec();
    record.push(2); // the last record
    key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(n), aead::Aad::empty(), &mut record).map_err(|_| anyhow!("could not encrypt"))?;
    let rs: u32 = 4096;
    let mut out = Vec::with_capacity(16 + 4 + 1 + as_public.len() + record.len());
    out.extend_from_slice(salt);
    out.extend_from_slice(&rs.to_be_bytes());
    out.push(as_public.len() as u8);
    out.extend_from_slice(as_public);
    out.extend_from_slice(&record);
    Ok(out)
}

/// A message encrypted for a phone (RFC 8291): a fresh key and salt each time.
pub fn encrypt(keys: &Keys, plaintext: &[u8]) -> Result<Vec<u8>> {
    let ua_public = b64(&keys.p256dh)?;
    let auth = b64(&keys.auth)?;
    if plaintext.len() > 3000 { bail!("the message is too long"); }
    let rng = SystemRandom::new();
    let mine = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng).map_err(|_| anyhow!("ecdh key"))?;
    let as_public = mine.compute_public_key().map_err(|_| anyhow!("ecdh key"))?.as_ref().to_vec();
    let ecdh = agreement::agree_ephemeral(mine, &agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, &ua_public), |s| s.to_vec())
        .map_err(|_| anyhow!("the phone's push key is not usable"))?;
    // A fresh random salt for each message.
    let salt: [u8; 16] = ring::rand::generate(&rng).map_err(|_| anyhow!("random"))?.expose();
    encrypt_with(&ecdh, &as_public, &ua_public, &auth, &salt, plaintext)
}

pub enum Sent {
    Ok,
    /// The push service no longer knows the phone (unsubscribed, reinstalled).
    Gone,
}

pub async fn send(vapid: &Vapid, s: &Sub, msg: &Message) -> Result<Sent> {
    let body = encrypt(&s.keys, serde_json::to_string(msg)?.as_bytes())?;
    let auth = vapid.authorization(&s.endpoint, chrono::Utc::now().timestamp())?;
    let res = reqwest::Client::new()
        .post(&s.endpoint)
        .header("TTL", "86400")
        .header("Urgency", "normal")
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("Authorization", auth)
        .body(body)
        .timeout(std::time::Duration::from_secs(30))
        .send()
        .await?;
    let status = res.status();
    if status.as_u16() == 404 || status.as_u16() == 410 { return Ok(Sent::Gone); }
    if !status.is_success() {
        bail!("the push service said {status}: {}", res.text().await.unwrap_or_default().chars().take(200).collect::<String>());
    }
    Ok(Sent::Ok)
}

// ── Every 15 minutes ─────────────────────────────────────────────────────────

/// The phones' books counted, and those with a book newly over told.
pub async fn check_all(state: &crate::serve::AppState, vapid: &Vapid) -> Result<()> {
    let now = chrono::Utc::now().timestamp_millis();
    let found = state.reads.run(move |conn| -> Result<Vec<(Sub, Due)>> {
        let subs = load(conn, None)?;
        if subs.is_empty() { return Ok(Vec::new()); }
        let cards = crate::drill::cards(conn)?;
        Ok(subs.into_iter().map(|s| { let d = due(&s, &cards, now); (s, d) }).collect())
    }).await?;
    for (mut s, o) in found {
        let (newly, keys) = decide(&o, s.threshold, &s.notified);
        if newly {
            match send(vapid, &s, &message(&o)).await {
                Ok(Sent::Ok) => {}
                Ok(Sent::Gone) => {
                    let e = s.endpoint.clone();
                    state.writer.run(move |conn| unsubscribe(conn, &e)).await?;
                    continue;
                }
                Err(e) => { eprintln!("push: not sent: {e:#}"); continue; }
            }
        }
        if keys != s.notified {
            s.notified = keys;
            state.writer.run(move |conn| save(conn, &s)).await?;
        }
    }
    Ok(())
}

pub fn spawn(state: crate::serve::AppState) {
    tokio::spawn(async move {
        let vapid = match Vapid::load_or_create(&state.db_path) {
            Ok(v) => v,
            Err(e) => { eprintln!("push: no key, no review reminders: {e:#}"); return; }
        };
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        loop {
            if let Err(e) = check_all(&state, &vapid).await { eprintln!("push: {e:#}"); }
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// A test notification, now: what the books are, or that none is over.
pub async fn test(state: &crate::serve::AppState, endpoint: String) -> Result<()> {
    let vapid = Vapid::load_or_create(&state.db_path)?;
    let now = chrono::Utc::now().timestamp_millis();
    let e = endpoint.clone();
    let (s, d) = state.reads.run(move |conn| -> Result<(Sub, Due)> {
        let Some(s) = load(conn, Some(&e))?.into_iter().next() else { bail!("this phone is not subscribed") };
        let cards = crate::drill::cards(conn)?;
        let d = due(&s, &cards, now);
        Ok((s, d))
    }).await?;
    let mut msg = if (d.total as i64) < s.threshold {
        Message {
            title: "Review reminder: on".into(),
            body: format!("You will be told when the books shown have {} moves or more to review (now: {}).", s.threshold, d.total),
            badge: 0,
            tag: "lpdo-review",
        }
    } else {
        message(&d)
    };
    msg.title = format!("Test — {}", msg.title);
    match send(&vapid, &s, &msg).await? {
        Sent::Ok => Ok(()),
        Sent::Gone => {
            state.writer.run(move |conn| unsubscribe(conn, &endpoint)).await?;
            bail!("the push service no longer knows this phone: turn the reminder off and on again")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drill::Card;
    use std::collections::BTreeMap;

    fn d(s: &str) -> Vec<u8> { b64(s).unwrap() }

    // RFC 8291, Appendix A: the example's message, byte for byte.
    #[test]
    fn the_rfc_8291_example() {
        let as_public = d("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        let ua_public = d("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        let ecdh = d("kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs");
        let auth = d("BTBZMqHH6r4Tts7J_aSIgg");
        let salt: [u8; 16] = d("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let out = encrypt_with(&ecdh, &as_public, &ua_public, &auth, &salt, b"When I grow up, I want to be a watermelon").unwrap();
        assert_eq!(
            URL_SAFE_NO_PAD.encode(out),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    fn card(due: i64) -> Card { Card { level: 1, due, right: 1, wrong: 0, last: 0, ..Card::default() } }

    fn sub(books: Vec<WatchBook>, threshold: i64) -> Sub {
        Sub { endpoint: "https://push.example/x".into(), keys: Keys { p256dh: String::new(), auth: String::new() }, threshold, books, notified: vec![] }
    }

    #[test]
    fn only_learnt_moves_due_count() {
        let now = 1_000;
        let mut cards = BTreeMap::new();
        cards.insert("a".to_string(), card(500));   // due
        cards.insert("b".to_string(), card(900));   // due
        cards.insert("c".to_string(), card(2_000)); // not yet
        // "d": new, no card.
        let b = WatchBook { name: "Catalan".into(), color: "white".into(), cards: vec!["a".into(), "b".into(), "c".into(), "d".into(), "a".into()] };
        // "b" in a second book too: once in the total.
        let n = WatchBook { name: "Najdorf".into(), color: "black".into(), cards: vec!["b".into()] };
        let d = due(&sub(vec![b, n], 2), &cards, now);
        assert_eq!(d, Due { total: 2, books: vec![
            BookDue { name: "Catalan".into(), color: "white".into(), due: 2 },
            BookDue { name: "Najdorf".into(), color: "black".into(), due: 1 },
        ] });
    }

    #[test]
    fn told_once_until_studied_below() {
        let cat = BookDue { name: "Catalan".into(), color: "white".into(), due: 30 };
        let naj = BookDue { name: "Najdorf".into(), color: "black".into(), due: 20 };
        let at = |total| Due { total, books: vec![naj.clone(), cat.clone()] };
        // Below: nothing.
        assert_eq!(decide(&at(44), 45, &[]), (false, vec![]));
        // At the threshold between the books: told.
        let (newly, told) = decide(&at(48), 45, &[]);
        assert!(newly);
        let m = message(&at(48));
        assert_eq!((m.title.as_str(), m.body.as_str(), m.badge), ("48 moves to review", "Catalan — 30\nNajdorf — 20", 48));
        // Still over: not again.
        assert!(!decide(&at(60), 45, &told).0);
        // Studied below: forgotten; over again: told again.
        let (newly, told2) = decide(&at(10), 45, &told);
        assert!(!newly && told2.is_empty());
        assert!(decide(&at(45), 45, &told2).0);
        // Told under the old rule (a book's key): told again under this one.
        assert!(decide(&at(45), 45, &["white|Catalan".into()]).0);
    }

    #[test]
    fn subscribe_and_watch() {
        let c = Connection::open_in_memory().unwrap();
        init(&c).unwrap();
        let keys = Keys { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4".into(), auth: "BTBZMqHH6r4Tts7J_aSIgg".into() };
        let s = Subscribe { endpoint: "https://web.push.apple.com/abc".into(), keys: keys.clone(), threshold: None };
        subscribe(&c, &s).unwrap();
        let b = WatchBook { name: "Catalan".into(), color: "white".into(), cards: vec!["a".into()] };
        watch(&c, &s.endpoint, vec![b.clone()]).unwrap();
        // Subscribed again (keys renewed): the books kept.
        subscribe(&c, &s).unwrap();
        let got = load(&c, None).unwrap();
        assert_eq!((got.len(), got[0].threshold, got[0].books.clone()), (1, 45, vec![b]));
        assert!(subscribe(&c, &Subscribe { endpoint: "http://x".into(), keys: keys.clone(), threshold: None }).is_err());
        assert!(watch(&c, "https://other", vec![]).is_err());
        unsubscribe(&c, &s.endpoint).unwrap();
        assert!(load(&c, None).unwrap().is_empty());
    }

    #[test]
    fn vapid_signs_for_the_endpoints_origin() {
        let dir = std::env::temp_dir().join(format!("lpdo-push-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("chess.db");
        let v = Vapid::load_or_create(&db).unwrap();
        // Kept: the same key the next time.
        assert_eq!(Vapid::load_or_create(&db).unwrap().public(), v.public());
        let a = v.authorization("https://web.push.apple.com/QH/abc", 1_000).unwrap();
        let t = a.strip_prefix("vapid t=").unwrap().split(", k=").next().unwrap();
        let parts: Vec<&str> = t.split('.').collect();
        let claims: serde_json::Value = serde_json::from_slice(&d(parts[1])).unwrap();
        assert_eq!(claims["aud"], "https://web.push.apple.com");
        assert_eq!(claims["exp"], 1_000 + 12 * 3600);
        // The signature checks with the public key.
        let pk = signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, d(&v.public()));
        pk.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &d(parts[2])).unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }
}
