# Changelog

All notable changes to LPDO are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Phone trainer: Due chart** — beside Study all's **Study**: the moves due
  for the books shown, now and ahead — a bar an hour over the next 48 hours
  or a bar a day over the next 30 days, each the total due by then (the part
  come due in it on top), tap one for its figures; below, how many more in
  3 h, 12 h, 24 h, 7 and 30 days.

## [0.28.0] - 2026-12-27

### Added
- **Phone trainer: Study all** — at the top of the book list, studies every
  book shown (its colour, ★ Favourites only) at once, round by round as a
  book's Study: up to 10 difficult moves, 45 moves due and 15 new ones, from
  whichever book they are in, each move once. The board turns for each
  chapter's colour. In the Log as "All books shown".
- **Difficult moves** — a move missed three times after learning it goes
  into the book's backlog of difficult moves, worked out from all your
  answers (so it starts with your history). Each round of a book's **Study**
  begins with up to 10 of them, the longest waiting first, due or not: look
  at each (the book's move as a green arrow, the one you keep playing as a
  red one, the drill's tabs, the whole line to step through), then a
  shuffled test, each in its line, the tabs hidden. Right at the first
  answer clears a move: it starts again as a newly learnt one (1 day, 3, 7…),
  and two more misses put it back. A miss keeps it in the backlog, for the
  next round. Then, optionally, review the moves again, and on to the
  round's 45 moves due (the difficult ones apart) and 15 new ones. At a miss
  the move you played is kept: the trainer says how often you played it
  there. The Log counts them; the review reminder does not.
- **Phone trainer: review reminder** — in **Server**, **Review reminder**
  has the server send a notification when the books the list shows (its
  colour, ★ Favourites only) have 45 or more learnt moves due for review
  between them, as Study all counts them (new moves do not count): checked
  every 15 minutes, the total on the app's badge. Web Push, encrypted, through Apple's
  push service; **Send a test** tries it.
- **Study log kept on the server** — a linked phone sends its study log on
  each sync, and the server keeps every session for good; a phone whose
  storage was cleared gets its last 30 days back at the next sync.
- **Analysis page** — a new **Analysis** page follows your own games through an
  analysis, as cards in five columns:
  - **To analyse**;
  - **Analysed myself**;
  - **Scheduled**: the training's date and the trainer, grouped by training;
  - **Add comments**: the training's day has come;
  - **Done**: the last 30 days.

  Games come onto it from My games (**Add to analysis** in the More menu, or
  in Details). Cards move by dragging or with their own buttons, and a click
  opens the game in Boards. Saving comments to a game in Add comments offers
  to finish it. The game lists mark these games (**Analysed** once done) and
  can filter by them. Details lists a game's steps, and backups keep them as
  PGN tags. See `docs/analysis-page.md`.
- **Phone trainer: favourite books** — ☆ beside a book's Study makes it a
  favourite; **★ Favourites only**, beside White / Both / Black, shows only
  those books. Kept on the phone until turned off.
- **Phone trainer: a position evaluated on the server** — in the drill's
  **Engine** tab, a position without Stockfish's evaluation (the end of a
  stretch being learnt, say) has **Evaluate on the server**: the server's
  Stockfish evaluates it as it does the ends of the lines — to the depth of
  Maintenance → Repertoire, making way for the Engine panel, at most 2
  minutes (`POST /repertoire/evaluate`). Kept on the server with the engine's
  results, and in the chapter on the phone, offline from then on. A
  chapter's figures now carry Stockfish's evaluation of any of its positions
  kept on the server — the Engine panel's too — not only of its line ends,
  and the Engine tab shows the one of the position on the board.
- **Phone trainer: your move chosen in the drill** — in the drill's **Moves**
  tab, each of your alternatives to the book's main move has **Make main**:
  the chapter on your server is changed so that this move is the main one
  there (the editor's Promote, done for that one position), and the drill goes
  on from where you are. The next sync brings the chapter back as the server
  now has it. Offered for chapters synced from your server, while it is
  reached; in the daily Review too.
- **Phone trainer: chapters taken in or left out** — **Manage chapters**,
  above a book's chapters, ticks them in or out (**Done**, in its place, ends it). There
  the chapters left out of the active repertoire are listed too, greyed, in
  the book's order, with their moves: tick one to take it in, and the sync brings it. Untick a chapter
  (an introduction, say) to leave it out: it leaves the phone, and the
  computer's active repertoire too; what you learnt is kept. The ticks go to
  the server together on **Done** — one sync, no question at each untick —
  and **Cancel** drops them. The book's row says how many are left out.
- **New moves learnt a stretch at a time** — a new move is no longer shown
  alone: its stretch of the line (your moves on to the next position where
  the opponent has more than one reply, at most 6 of yours) opens in
  **Learn** (Review, so named here) first — ▶ through it, with its comments, the book's arrows and
  the Moves tab, which marks the opponent's replies by the database (3% or
  more) *left out* (in the book, not in your lines) or *not in book* (a
  gap); the status says "Learning new moves (4 of 15 learnt)" — then
  **Test** (also in place of ▶, a moment after the stretch's end) replays the line
  from its first move and asks your moves in the stretch. Stretches go by the games of their first position;
  a round takes them whole. In any line, **Learn this stretch again** does
  the same for a stretch gone hazy (a miss counts; the walk-through alone
  changes nothing).
- **Study log** — on the phone, **Log** (beside White · Both · Black) shows
  what you studied: the last 30 days as a bar a day (moves reviewed and
  new), this week's days, moves and time, the days running, and each day by
  book (Study, its rounds) and chapter (drills): moves reviewed and new, the
  share right at the first answer, the time (long pauses left out). Kept on
  the device. A book's row says what was studied today.
- **Study: the day's rounds go on** — opening Study again the same day goes
  on with the next round's number, and a round left part-way is taken up
  where it was (what it still owes of its 45 and 15); the round's end adds
  the day's totals. Kept on the device.
- **Phone trainer: ★ Favourites only** — above a book's chapters, shows
  only the chapters you starred (☆); kept on the phone until turned off.
- **Drill: a move in the Moves tab opens its line** — a move tapped in the
  book's moves is reviewed, its line, as one tapped in the Tree tab.

### Changed
- **New per round** — the setting beside Lines and Cut rare ends, called
  *New a day* before: the new moves in each round of a Study (and the moves
  due, three times as many). A chapter's drill still takes it as a day's.
- **Another book's move is a miss** — where your active books give you
  different moves in a position, playing the other book's move now counts
  as a miss (it was taken with "try again"); the drill still says whose move
  it is.
- **The Analysis page is now Boards** — the page of the games opened on the
  board, with its menu entries: **Open in Boards**, **Open the 3 selected in
  Boards**. The name Analysis now belongs to the new page of one's games
  being analysed.
- **A book's Review is now Study, in rounds** — **Study** on a book (on the
  phone and on the computer) drills its active chapters as one, round by
  round: up to three times **New a day** of your moves due (45 at 15 a day),
  the most overdue first across the chapters, then up to **New a day** new
  moves, the position with the most games in the database first, across the
  chapters (never a move before a new move of yours on the way to it; a
  chapter's own drill teaches its new moves in the same order). After a round: enough
  for today, or **Another round**. The book's line shows its moves
  difficult, due and new; **Study** is in the open book (on the phone) and
  only when there is something to study; in a study the Session tab shows the round's
  progress and the book's totals. A book shows its moves in all, each once (on
  the phone under its name, on the computer beside Study). **Lines**, **Cut rare ends** and **New a day** are
  also set above the books and chapters (on the phone) and above a book's
  chapters (on the computer), whose figures follow them. With **Auto** on it goes from chapter to
  chapter by itself. The book's *learning chapter* is gone — new moves come
  from every active chapter — and with it ⋯ → **Learn new moves from this
  chapter** and the *learning* mark. Before, the review taught new moves only
  from the learning chapter, and none where no chapter was chosen.
- **Daily review: on your lines** — a book's review asked every main line of
  each chapter, whatever **Lines** and **Cut rare ends** said (only the
  learning chapter followed them), and counted its moves due the same way.
  It now follows them in every chapter, as a chapter's drill does, and so do
  the counts ("Review · 23", each chapter's moves due), on the phone and on
  the computer. A move due only on a line your settings leave out keeps its
  schedule but is not asked: the review says how many ("3 moves due outside
  your lines (80%, rare ends cut) are not asked — raise Lines …"), in its
  Session tab and at its end, and on the computer in the Review button's
  tip. On the computer the counts take a moment after a book opens: its
  chapters with moves due are read to count them.
- **Drill: Review stays where you are** — at the end of a line (or anywhere
  in a test), **Review** starts at the position on the board instead of going
  back to the start; ⏮ and ◀ go back.
- **Drill: stop at every line's end, or go on** — an **Auto** switch beside
  **Next ›**, the same at every line's end, a miss or none (a line without a
  miss went on by itself, one with a miss stopped). On (filled): the next
  line starts by itself — one with a miss stays in the session's lines,
  ‹ Previous; off: every line stops at its end, with Test it again, Review it
  or Next. Kept per device. A line tested again (after **Review**, say) goes
  on by itself too when its test is done.
- **Phone trainer: books first** — the trainer opens on the books, each with
  its **Review**; a book opens on its chapters. **★ Favourites** above the
  books lists the favourite chapters of every book (it replaces the
  "Favourites only" switch).
- **Drill: opens at once** — a chapter's drill was set up by replaying every
  line from the start, the shared openings over and over: seconds on a big
  chapter on the phone, and the list did it for every chapter whenever it
  was drawn. Each move is now played once per chapter, and the phone keeps
  the positions with the chapter, so a drill opens without replaying
  anything. Cutting the rare ends (**Cut rare ends**) no longer slows down
  with the chapter's size either.

## [0.27.1] - 2026-12-14

### Fixed
- **Release build** — the 0.27.0 build stopped on every platform because two of
  the client's Tauri packages were a minor version ahead of the app's Rust
  crates; they are back in step. 0.27.1 ships everything listed under 0.27.0.

## [0.27.0] - 2026-12-14

### Added
- **The phone trainer synced with your server** — **Server** in the trainer
  takes your server's Tailscale address (`https://….ts.net`, Tailscale Serve)
  and its access token. Then the trainer syncs when it opens, after each
  drill and on **Sync**: answers given on the phone go to the server and the
  merged cards come back, the active books' chapters come as they now are (a
  chapter changed on the computer is fetched again, one switched off leaves),
  and the drill's settings are one for both. Each book has its **Review** on
  the phone too. Offline, it drills as before. See
  docs/remote-server.md, *HTTPS for the phone trainer*.
- **A changed move said so** — where a book's move changed (a variation
  promoted), the drill shows the new move with "Changed: the book now plays
  14.Qxc7 here — you knew 14.Rxb4."
- **The daily review** — **Review · N** on a book's row goes through the
  moves of yours due today across the book: chapter after chapter in the
  book's order, only those with moves due, every main line and only the
  moves due; a move in several chapters is asked once. Then the book's
  **learning chapter** (⋯ → **Learn new moves from this chapter**, marked
  *learning*) with the day's new moves. Each chapter shows its moves due.
- **Progress on the server** — the desktop drill's answers are kept by the
  server, every one as an event, and each move's schedule worked out from
  them: one schedule for the whole repertoire, ready for the phone to sync
  with. The cards the browser kept before are brought over once. The day's
  new moves (**New a day**) count across the repertoire, no longer per
  chapter — on the phone too.
- **Where your books disagree** — **≠ N** on a book's row lists the
  positions where its moves of yours differ from another active book's or
  chapter's, each chapter a link to its board there. Switch one off to
  decide; left as they are, the drill takes the other book's move without a
  miss and says whose move it asks.
- **The book's moves next to the database's** — where a repertoire chapter
  has more than one move from the position on the board, the tab of the
  database's moves lists them first, under **Book**, in the chapter's order
  (*main*, then *alternative*), each with the database's figures for it,
  and the database's moves under **Database** below. The position is found
  wherever the chapter reaches it, by transposition too. A blue dot on the
  tab's name says there is such a choice here while another tab is open.
  The drill's Moves tab (on the phone too) lists **the book's moves here**
  the same way — every move the chapter has from the position on the board,
  not only the line's — with their share and score, and the same dot; while
  one's own move there is asked too, before it is played. The database's
  figures in that tab are of the same position now — the moves played from
  it, the line's move marked where it is known — not of the one before the
  move just played.

### Changed
- **The access token for what a proxy forwards** — the server keeps an access
  token even bound to 127.0.0.1, and a request a proxy forwarded (Tailscale
  Serve's `Tailscale-User-Login`, `X-Forwarded-For`, `Forwarded`) needs it, as
  one from the network does. The machine's own callers still need none.
- **The drill asks only one's main moves** — a line through one of one's own
  alternatives (a second move of one's own at a branch, such as 14.Qxc7
  next to the main 14.Rxb4) is no longer drilled, at 100% coverage either:
  at each of one's turns there is one move to know. The opponent's branches
  are drilled as before.
- **Reference is now Moves** — the tab with the database's moves, on the
  Analysis and Repertoire pages and in the drill.

## [0.26.0] - 2026-11-27

### Added
- **Model games print** — a model game (or a reference game) on the
  Repertoire page's board has **Print…** and **Export as PDF…** in its More
  menu, as a game on the Analysis page has: the same pages, with the players,
  ratings, event and date from the game's own headers. Several print as one
  document, named for the book: **Print the N selected…** and **Print all
  model games…** (and the same as PDF) in the More menu and in the list's
  own ⋯, in the list's order. The More menu also copies a model game's PGN.
  A course's export writes both players into `[White]` — "Yilmazyerli, Mert
  vs. Dolgun, Can (Ayvalik Petro, 2022)" — and leaves Black a question mark:
  the page sets White and Black each on their line, with the event and the
  year the line names, and leaves out the tags' own event and date, which
  are the course's name and the day of the export.
- **Print: the text size** — the Print dialog (and Export as PDF) sets the
  text in three sizes: **Small**, the size everything was printed in until
  now; **Medium**, about a third larger and the new default; **Large**,
  half as large again. The running header at the top of the page grows with
  the text (a name too long for its line ends in "…"); the page, its two
  columns and the diagrams stay as they are, and the pages beside the
  options show what each size costs in paper. The size chosen is kept for
  the next printing.
- **Print: a diagram at every note** — a new option in the Print dialog
  (and Export as PDF) draws the position after every move that has a
  comment, an arrow or a ringed square, and wherever variations branch
  off, in the main line and inside the variations — as well as wherever
  the game marks a diagram itself (`[#]`). The board comes between the
  move and its comment, so the comment is read with the position in view,
  and the moves after a comment start a line of their own;
  where variations branch off it comes straight before the move they are
  alternatives to, so what each of them opens with is read under the
  position it starts from. The choice is kept for the next printing.
- **Print: arrows and rings in the diagrams** — a diagram of a move the
  annotator drew on shows what was drawn: the arrows and the ringed
  squares, in their colours, turned with the board. Until now a printed
  diagram was the bare position.

### Changed
- **The server's memory budget is a setting, and half the machine by
  default** — it was four fifths of the machine's memory, fixed. The database
  takes what it is allowed before it starts working on disk, so on a machine
  that runs anything else an ordinary large query could end with the system
  stopping the server: the moves from the starting position over a database
  of 14 million games took 8 GB under the old budget, and the same 4.6 s
  within 4 GB under a smaller one. Maintenance → Engines → Stockfish now has
  the figure as a field beside the split it is divided into — between 2 GB
  and nine tenths of the machine, applied at once (a hash that no longer fits
  is brought down with it), kept in `memory.json` beside the database. An
  existing installation moves to the new default; raise it on a machine that
  runs only LPDO. A machine of 8 GB or less keeps 4 GB, or its old four
  fifths if that is less.
- **Updated dependencies** — rustls 0.23.46 and the client's npm packages.

### Fixed
- **Print: what a variation opens with** — a comment at the start of a
  variation, before its first move ("Also possible is…", "The game
  went…"), was left off the printed page and out of the PDF. It is printed
  inside the bracket, before the move; a `[#]` in it draws the position the
  variation starts from, unless that board is already on the page.
- **Print: a game's heading parted by the end of a column** — printing
  several games, a heading could be left with White at the foot of one
  column or page and Black at the top of the next, or stand whole with its
  moves overleaf. The heading now stays in one piece and above the first
  of its moves: with no room left for that, the game starts the next
  column, with no rule drawn under the game before it.
- **Repertoire: a ⋯ menu longer than the room below it** — with the
  model games' list low in the window, the foot of its menu (Print…,
  Export as PDF…, Delete…) ran off the window's edge and could not be
  reached. A menu that does not fit on its side of the ⋯ now opens to the
  other side when there is more room there, and scrolls within itself in a
  window too low for it either way.
- **Adding a game no longer costs what the whole database costs** — every
  import, even of one game, first loaded a fingerprint of every game of the
  last year and afterwards rewrote every player's game count: about 10 s and
  over 2 GB on a database of 14 million games, enough to have a server near
  its memory budget killed by the system. An import of up to 256 KB now looks
  for a game's duplicates among its white player's games — and by its
  ChessBase GameId, where a database built from ChessBase exports used to
  have all of its ids loaded — and recounts only its own players (half a
  second for one game); a larger one loads the fingerprints a million games
  at a time.
- **A job lost to a server restart says so** — when the server restarted
  while a job ran (a crash, an update, the machine out of memory), the job
  was gone and the window that started it sat at "Running…" until it was
  closed. The client now asks after its job every few seconds: a job the
  server no longer knows ends with "The server restarted while this was
  running", and a connection that only dropped is picked up again where it
  was.
- **Online accounts: the daily sync never ran** — an account marked *daily*
  was synced on *Sync now* only: the daily run fetched the game sources and
  left the accounts out. It now syncs every daily account not synced since
  the day's run (at the time set under Sources, and on the server's next
  start after a missed one); one that fails is tried again within the hour.
  The sync shows in Activity under its name, and "synced …" gives the time
  in local time (it was UTC, an hour or two early).
- **Engine: a move listed twice** — past a few seconds of searching,
  Stockfish reports a line it is searching again within a depth with only a
  bound score; those were skipped, and the line's old move stayed in its
  place while the move had already moved up the list. The Engine panel, the
  Strong counts and the repertoire's line-end analysis could then show a
  move twice, at two depths and two scores, and count it twice as strong
  (2% of the results kept). Such a line now waits for its exact score; the
  results kept that name a move twice are removed at the server's start and
  analysed afresh when next shown.

## [0.25.0] - 2026-10-25

### Added
- **One's own online games, the server side** (#90) — accounts on Lichess
  and Chess.com linked to your player (`/accounts`); their games synced
  into the private collection *My online games* by the daily update and on
  request, incrementally, nothing twice. A handle is a player of its own,
  marked by its platform, never resolved against the FIDE list nor merged
  with a real name; your games through a linked handle count as yours in
  the repertoire's figures and game lists, within a scope: all, over the
  board only, online only. Every game imported from now on keeps its time
  control and its class (bullet, blitz, rapid, classical, correspondence).
  Online games never count in the reference figures.
- **Online accounts** — a tab of the Maintenance page: link a
  handle on Chess.com or Lichess to your player, *Sync now*, daily on or
  off, unlink (the games stay), and the day the games are synced from — a
  year back by default; empty for the whole history. Linking syncs at
  once; after that only the new games come in.
- **Recent games** — a page of its own (Home, and *Recent* in the bar):
  your games of today, three days, a week or a month — over the board and
  online, all, or either — each with the chapters it went into (one per
  book, when the books overlap; the one it went furthest in first) and
  the verdict in each: in book to the end with the last book move, you
  deviated at a move (with the book's main move there), the opponent
  deviated (with every answer the book has) —
  or not in the repertoire; the time control as 3′+2″, and the time of
  day an online game was played (both in local time), a day's games
  latest first; the columns Date, Game (the players, then the result),
  Time control, Repertoire book, Deviation, the long lines wrapping; the players (or the date)
  put the game on the Analysis board, from your side; a chapter's line
  puts the chapter on the Repertoire page's board where the game left it.
  A tally of the period at the top; the time classes as filters.
- **Which of your games count** — on the Repertoire page, above your
  games in a chapter or a book: all, over the board or online, and the
  time classes (bullet, blitz, rapid, classical, correspondence, no clock);
  the book's figures count the same games. The Games page filters by time
  control too, and the player search marks a handle with its platform.
- **Rating and performance in the figures** — a chapter's figures carry,
  for each move, the median rating of those who played it and their
  performance rating with it (from ten rated opponents); the Reference tab
  on the phone shows the performance against the rating, "+30", green or
  red where it is 40 points or more off what the side scores on average
  (White about 35 above the rating, Black 35 below). Analyse
  the chapter again for figures stored before — or every chapter at once:
  **Analyse all chapters again** on the Maintenance page, under the
  repertoire's settings, works out the figures of every chapter of the
  active books anew, in the background (Stockfish's line ends are kept).
- **Switch between this machine's server and a remote one** — a toggle
  on Maintenance → Others → Server connection. The remote server's
  address and token are remembered, so switching takes one click.

### Changed
- **Updated dependencies** — zip 9, sevenz-rust2 0.24, Tauri 2.12.2,
  DuckDB 1.10506.1, rustls 0.23.45, tokio and the Tauri plugins.
- **A chapter left right where the game reached it counts from move 4** —
  on the Recent games page and the Analysis page's Repertoire tab, a game
  that reaches a position only one chapter of a book has (by any move
  order) and leaves it there now shows that chapter, "You deviated at
  5.d4. Book move: 5.d3", when the move left with is move 4 or later;
  earlier it is still only the book's grey row (1.c4 e5 2.g3 is not a
  1...e5 chapter that plays 2.Nc3).
- **Send to phone: the comments go too by default** — the checkbox is on;
  untick it for a chapter only to be drilled.
- **The drill's screen, on the phone and the desktop** — the lines of a
  session are walked back and forth at any point, also in the middle of a
  line (*‹ Previous · Next ›*; after the last, a new line). **Test · Review**
  is switched at any point, from where one is (at a line's end, the line
  over again). A line tested again goes as the drill does: the moves known
  and not due are played by themselves, so it comes straight to the moves
  missed. What there is to know is in tabs under the board — **Line**,
  **Comments**, **Engine**, **Reference**, **Session** (where the lines'
  coverage and *New a day* now live) — a dot on a tab where there is
  something to see; the tab chosen is kept. The board keeps its size on the
  phone, whatever the panel says.
- **Tree** — a tab with the chapter's whole tree, each variation on its own
  line under the one it leaves: the line at hand in bold, the session's
  other lines plain, the lines the coverage leaves out grey, switched-off
  ones struck; the move at hand marked. A move tapped is reviewed from
  there, its line, out of a test if one is on. The line at hand is in
  blue, the session's other lines plain, the rest grey.
- **Room to read** — on the phone, a button at the end of the tabs shrinks
  the board to a third of the screen while one reads the tree or the
  comments, and back. The end-of-line buttons went: *Test · Review* and
  *Next ›* above do the same. Sideways, the board is a square of the
  screen's height and the panel takes the rest of the width; the header is
  one line.
- **Lines: 80 · 95 · 100%** — the session's coverage choices, 80% (Pareto's)
  the default, in place of 50 · 75 · 90 · 100: half the games left out too
  many lines. At 100% the whole chapter is trained, your own alternative
  moves at a branch too (they were left out, the coverage not counting
  them). The choice is kept on the device, and the chapter list counts
  with it.
- **Cut rare ends** — a line chosen was trained to its last move, books
  carrying variations nobody plays. With the switch (Session tab, on by
  default, kept on the device), the lines' ends are cut where they get
  rare: a move is valued by the share of the chapter's games that reach it
  — lowered by the opponent's moves only, never by your own rare move or
  novelty, and nothing below an opponent's move never played — and the
  least valued are cut first, the longest line first among equals, always
  after your move, keeping the coverage's share (80 or 95%) of the lines'
  use. At 100% nothing is cut. The Session tab says how many moves went.

### Fixed
- **One move, one row** — the moves from a position (the Reference tab, a
  chapter's figures and the drill's replay, one's own games through a
  chapter) counted a move once per spelling: "Nf3" and "Ngf3" as two moves
  where the other knight is pinned, "Nf3" and "Nf3+" likewise. Games
  imported before 0.19 keep their source's spelling in the positions index;
  the spellings are now merged into the move's canonical one wherever the
  figures are made, with all the games of each.
- **Send to phone: a long chapter reads through** — a chapter with comments
  (50 KB, 130-odd parts) stalled at a few percent: the phone's decoder only
  counted a mixed frame once the parts mixed into it were known, and a phone
  that joined after the first, plain pass needed two to two and a half times
  the parts. The trainer now solves the frames as they come, so every frame
  that brings something new counts and a chapter is read at its parts plus a
  few — about half the time from a cold start, and the bar moves with every
  frame. The frames are unchanged; the trainer updates itself on its next
  start online. The transfer test in Maintenance works above 64 KB.

## [0.24.0] - 2026-10-12

### Added
- **Drill a chapter** — **Drill** beside a chapter's *Edit lines…*: the
  opponent's moves are played, yours are entered on the board. Lines are
  chosen up to a share of the games that stay in the chapter (50 / 75 / 90 /
  100%). A miss shows the book move with its share and score and an arrow, and
  you play it. Each own move is a card: right → the next box (1, 3, 7, 14, 30,
  60 days); missed → asked again in the session. Only what is to be practised
  is asked — a move known and not due is played by itself; a move never met is
  new: shown first with its figures, asked later in the session. **New a day**
  (5, 10, 15, 25, all) per chapter; the session's end offers *Learn 15 more
  today* and says what is left.
- **Test again and review a line** — a line with a miss stops at its end, the
  line as text with the miss marked. **Test again** plays it from the start
  with your moves asked and nothing shown; **Review** steps through it by hand
  (⏮ ◀ ▶ ⏭, the arrow keys, swipes on the phone, a move tapped in the line)
  with the chapter's comments, the three most played moves in each position
  with share and score, the book's arrows and circles (or the moves', *Arrows:
  Book · Moves*) and, at the end, Stockfish's evaluation of the line's last
  position. *Next line* any time.
- **LPDO Trainer — the drill on the phone** — a web app at
  https://specure.github.io/lpdo/trainer/ that works offline once opened (add
  it to the Home Screen on an iPhone). Chapters are listed by book in the
  book's order with what is due and new; ☆ favourites, *Favourites only*,
  *White · Both · Black*. Chapters come from the desktop: **Send to phone…**
  in a chapter's ⋯ menu plays the chapter as a loop of QR codes the phone
  reads with **Scan**, with or without comments; or **Save for phone…** writes
  a `.lpdo.json` file the trainer adds with **File**. A chapter sent again
  keeps its progress.
- **Stockfish at the ends of the lines** — the chapter analysis (*Analyse*,
  *Analyse all* and the background analysis) has Stockfish evaluate every
  line's last position after the database's figures, on the server:
  Maintenance → Repertoire, *Stockfish at the ends of the lines: depth*, 24 by
  default, 0 for off. The drill's review shows it. A chapter is marked ✓
  analysed only once Stockfish is done, and the chapter list follows the
  background analysis without a reload.
- **Sending to the phone, adjustable** — Maintenance → Repertoire: bytes a
  frame, frames a second and the code's size, per computer; **Test with the
  phone…** measures how well the phone reads the codes and says what to
  change.
- **The Books and Files lists open in a flyout** — with the books folded on
  the Repertoire page, or the file list on the PGNs page, a click on the strip
  opens the list beside it, over the chapters, at a readable width. A pick
  closes it, as do a click elsewhere, Escape or the strip again. The pin in
  its header keeps the list open in the layout; in the open list the filled
  pin folds it back to the strip.
- **A drag past the minimum folds the panel** — dragging the books or the
  chapters narrower than their minimum snaps them to their strip.
- **New empty chapter opens ready to rename** — the chapter is on the board
  with its name selected; typing replaces it, Enter saves.

### Changed
- **The chapters' ⋯ menu in sections** — Add; the chapter on the board (its
  name as the heading, or "N selected chapters"); Phone; All chapters; and
  Delete last, apart, in red. *Analyse* and *Remove FENs* also work on the
  chapters picked.
- **The whole book counts only the games its chapters have** — games that left
  the book before reaching any chapter no longer count in "The whole book" in
  Your games, and overview chapters (Introduction, Quickstarter, … Overview)
  count no games.
- **A whole-book game opens its chapter where it left it** — a click on one of
  your games in the whole book's list puts its chapter on the board just
  before the deviating move and previews the game there; the list stays.
- **The Repertoire page comes back as left** — the book shown and "The whole
  book" are remembered, not only the chapter. A chapter that fails to load
  (the server busy or restarting) is retried every 3 s instead of forgotten.
- **Panel dividers** — a divider resizes the two panels it separates and
  nothing else, across a folded strip too: with the chapters folded, either
  divider beside the strip trades the books against the board and the strip
  keeps its width. The resize cursor shows on the line itself, where a drag
  works.
- **Activity panel** — the server's own chapter analysis reads "Background
  analysis of a repertoire chapter"; Maintenance → Repertoire says "Analyse
  chapters in the background, once left alone for … minutes".
- **Top bar and Analysis tabs** — labels stay on one line; in a window too
  narrow for the bar, it scrolls sideways instead of squeezing.
- **APT repository** — `packaging/APT-REPO.md` says how to add the LPDO source
  back after an Ubuntu release upgrade disables it.

### Fixed
- **Panel dividers moved only on the second attempt** — hover, press and drag
  did nothing; a second press worked. One press-and-drag moves them now.
- **Folded strips grew** to a panel's width after a chapter was added or
  deleted, and a new empty chapter was dropped straight away, the page falling
  back to the empty view.
- **Unfolding a panel** landed it at its minimum width rather than the width
  it had.
- **The background analysis went over the same chapters again after every
  server restart** — the job's deeper result at a line end was not kept over
  the Engine panel's shallower one with more lines. The job asks for as many
  lines as the kept result has.
- **The server was slow during a background analysis** — one line end could
  keep Stockfish busy for hours (each gets at most 2 minutes now, the depth
  reached is kept); a line ending in checkmate looped the job (such ends are
  no longer asked for); and the job held one of the read connections with
  every fourth request queued behind it (reads go to the least loaded
  connection).
- **The activity panel seemed gone** — clipped by the top bar once the bar
  learned to scroll sideways.

## [0.23.0] - 2026-10-09

### Added
- **Comments and variations in the game preview** (Players, Games and the
  Analysis board's related games) — the move list shows a game's comments,
  `!`/`?` marks and variations, not only its main line. Clicking a variation's
  move shows that position on the preview board; ← → step along the
  variation, and back past its first move returns to the main line.
- **The result after the moves** — the game preview and the Analysis board's
  move list end with the game's result on a line of its own (none for `*`).
- **Flip the preview board** — the game preview's board has the Analysis
  board's flip button, to see the game from Black's side; it stays as left.
- **One game preview everywhere** — the Analysis board's preview of related
  games is now the same as the Players and Games page's: **Details**, **Open
  in Analysis** in the **More** menu, the flip button, comments and
  variations.
- **Annotated copies fill in games you already have** — importing a game the
  database already holds, with the same moves, adds the comments, variations
  and `!`/`?` marks the stored game lacks. Nothing is replaced: a broadcast
  copy keeps its clock times beside your notes. The game keeps its headers,
  collections and visibility. Games imported before comments and variations
  were kept get them back by importing the annotated PGN again. A ChessBase
  `GameId` finds the game however long ago it was imported.
- **Player profiles from a game** — on the Analysis board, both players'
  names carry a **Profile** button, opening the same profile as on the
  Players page.
- **Keyboard in the game list** (Players and Games) — ↑ ↓ preview the
  previous and next game, ← → step through its moves from the list itself,
  without clicking the move list first.
- **Details in the game preview** — the preview's header has the Analysis
  board's **Details**: the game's full headers, its visibility and
  collections, changeable there.
- **A game's repertoire** — on a game in Analysis, a **Repertoire** tab lists
  the chapters of your books the game went into: White's or Black's books (a
  switch; your own colour when you played the game), in each book the
  chapters it played on in — past the moves they all share, by any move
  order — with how far and who deviated where. A book the game only started
  is one grey row ("White left the book at 3.Nc3 · the book has 3.Nf3");
  overview chapters are left out. The tab shows how many ("Repertoire · 2");
  inside a variation or a trial line it follows that line. A click puts the
  board on the critical position — the last one in the book, just before the
  move that left it; a double click opens the chapter on the Repertoire page,
  its board there. (#365, #367, #368, #370)
- **Your games from your side** — one of your games (the player set on
  Home) shows with your colour at the bottom: in the game preview (My games,
  Players, Games) and when opened in Analysis. (#367)
- **The whole engine line on hover** — a line too long for its row shows in
  full in a card when hovered, for every engine. (#369)
- **Overview chapters** — a quickstarter, an introduction or an overview,
  told by its name or set by hand in the chapters' menu, takes none of your
  games from the other chapters; what it lists is a setting under
  Maintenance → Repertoire. (#362)
- **A game that transposes to another chapter** counts only for the chapter
  it went into, or — a setting under Maintenance → Repertoire — shows in both,
  the one it left saying "transposed at 6.Nc3 to …". (#363)
- **Model or reference game, by hand** — a book's model games can be made
  reference games and back (several at once), where the comments tell it
  wrong. (#351)
- **A Backup tab** under Maintenance: a collection's and the repertoire's
  backups in one place, one folder, both as zipped PGN. (#352)
- **My games in the top bar**, and **Browse games** and **Analysis board**
  cards on Home: both list the same places in the same order. (#353)
- **F2 on a chapter** selects its name, ready to type over. (#349)
- **Remove FENs** for model and reference games too. (#354)
- More annotation signs in the move list: $44 (compensation) and other
  common ChessBase NAGs (=∞, ⟳, ⇆, ⊕, ∆, N). (#346)

### Changed
- **Navigation buttons** of the game preview and the position explorer look
  like the Analysis board's, instead of orange ⏮ ⏭ emoji.
- **Open in Analysis** moved into the game preview's **More** menu, which
  now sits at the far right, after **Details**.
- **Trial lines** — a step back takes back only the last move tried, as on a
  physical board (#356); a move the line already has is followed instead of
  starting a trial line that repeats it (#364).
- **The daily backup's status** says when — "Last saved today at 12:41 PM" —
  not only which day. (#357)
- **Merging chapters**: a conflict names the chapters each version came from,
  not the target where it had nothing there (#355); a "Please wait" cover
  holds the page while the chapters are read (#347).
- **Stockfish and Lc0** show the Strong count only — the opponent's legal
  replies said little; chessdb and Lichess keep both. (#369)
- Panels keep their widths on the Repertoire, Players, Games and PGNs pages
  (#350); chapter and book rows keep their spacing while arranged (#348).

### Fixed
- Scrolling the game list fast could load the same page twice and list its
  games twice.
- **Removing duplicate games** keeps the copy with the most comments and
  variations a person wrote, not the longest one — a broadcast's clock times
  no longer outweigh your notes — and the copy kept is public if either was.
- **Importing a PGN with null moves** into the repertoire — ChessBase's `--`,
  a pass (a resignation written as "47. -- 0-1") — stopped the whole import
  as "not a legal move". A pass now goes with the rest of the line it is in.
  (#345, #366)
- Folding the Books or Chapters panel no longer throws away an edit of the
  lines in progress. (#354)

## [0.22.1] - 2026-10-02

### Added
- **Reference games apart from model games** — a book's games without
  comments of their own (courses call them reference games) are listed
  under **Reference games**, the annotated ones under **Model games**;
  decided from the games themselves, a game moving between the two as
  comments are added or taken out.

### Fixed
- **macOS** — the macOS app is built again; 0.22.0 shipped for Linux and
  Windows only, its notarization refused by Apple.

## [0.22.0] - 2026-10-02

### Added
- **Opening repertoire** — books and chapters, loosely the shape of an
  opening course: a book for a course or a topic, with the colour you play it
  from, an author, a course link and notes; chapters as one tree of lines
  each, added empty, from pasted PGN or PGN files, several at once (one
  chapter per game, named from its headers or the file), exported as PGN.
  The Repertoire page keeps the books and the chapters in panels on the left
  and the chapter on the board beside them, the board turned to the book's
  colour, with the Reference tab and the engines for every position, a
  Lines tab (click a line or any of its moves; ↑ ↓ for the previous and
  next line, End for the end of a line), and the editor to adjust the
  lines. Books and chapters are marked active, and any move can be
  switched off — "not in my repertoire from here" — greyed
  with everything below it, the switch kept in the PGN. Chapters can be
  merged — the same course imported twice, or a section split over several
  files: new moves become variations, missing comments are taken over, and
  where the comments differ you choose which stays, the differences marked
  in yellow; each line's chapter can be noted at its end. Chapters are
  selected as in a file manager (click, Shift-click, Ctrl-click) for Merge,
  Rename (F2) and Delete, and rearranged by dragging or ↑ ↓; books are
  rearranged the same way, and the keys go to the panel clicked last —
  ↑ ↓ step through the books or chapters, F2 edits the book or renames the
  chapter, M rearranges, Enter ends. Books keep **model games** — complete
  annotated games showing a course's ideas — in a list of their own under
  the chapters, imported or pasted from PGN (or a chapter made one), outside
  the repertoire; each with its result, set in the list, in its `[Result]`
  and after its moves, and exported and imported with the book. **Off: my
  sidelines** in the Lines tab switches off every alternative to your own
  moves at once. Chapters can be renamed
  together, by find and replace over their names, with a preview. Chapters
  are analysed for practice on request (Analyse chapter / all chapters): the
  database's figures for every position, kept until analysed again; the
  chapter list and the Lines tab show what is analysed. Your own games
  through a chapter's positions are looked up live — with the book's colour,
  from the last 12 months (Maintenance → Repertoire) — and the chapter list
  shows, per chapter, how many of your games went
  into it with your score and performance, and for the whole book — picked,
  its games are listed under My games, each with its chapter; the **My
  games** tab lists the chapter's games and
  where each left it — by you or your opponent — the board going there on a
  click. Remove FENs from comments (a chapter, or all of them) deletes the
  FEN strings exported courses leave in the text. Books exported (or backed up
  together, Maintenance → Repertoire) carry their name, colour, author,
  link and notes, and **Import…** beside Books makes them again one to one,
  each a new book; importing shows its progress and takes about a second a
  book. Design in
  `docs/design/opening-repertoire.md`. (#327, #329, #333, #334, #335, #336, #337)

### Fixed
- **Home: your profile showing another player's games** — the profile kept
  the player's database id, which changes when the players are renumbered;
  the card then showed the statistics of whoever has that id now. The
  profile is now looked up by FIDE id (or name) and its stored id corrected
  (as "My games" already did, #249).

## [0.21.0] - 2026-09-27

### Added
- **Stockfish on the server** — the Engine panel's Stockfish tab analyses
  with an engine you install on the machine running the server (the install
  guide is in the app and in `docs/chess-engine.md`), with several lines,
  threads, hash and a depth to stop at set under Maintenance → Engines, where
  a benchmark compares settings. LPDO checks for a newer Stockfish once a day.
  The engine's hash shares one memory budget with the database. (#309, #310)
- **Lc0 beside Stockfish** — a second local engine, optional, judging a
  position as win · draw · loss from a neural network; fast with a graphics
  card (CUDA), with its own network, backend and node limit. (#312)
- **Replies & Strong for the local engines** — for each candidate move, how
  many replies the opponent has and how many are strong (within a set
  threshold of the best), the way chessdb.cn shows them: counted by helper
  engine processes, several candidates at once, with the progress shown per
  row. Stockfish's helpers search the best five replies — exact counts up to
  four, "5+" beyond — enough to spot a move that leaves only one or two good
  answers. (#313, #315)
- **Engine results kept in the database** — the furthest result for every
  position Stockfish or Lc0 analysed outlives restarts, per engine version;
  after an upgrade the older version's result shows, labelled, until the new
  one has its own. chessdb.cn's and Lichess's answers are kept the same way, so
  a position once answered is not asked again. Maintenance → Engines lists
  what is kept and deletes it. (#315, #324)
- **Every engine marks moves the same way** — "!" within its "Strong within"
  threshold of the best, unmarked within "Neutral within", "?" beyond; the
  Strong column counts replies by the same threshold, so a move marked "!" is
  one of the strong replies to the move before it. Each engine's thresholds
  are set under Maintenance. (#313)
- **A move's deeper analysis feeds back** — when a move has been played and
  the position after it analysed deeper, the move's evaluation, line, mark
  and strong count in the position before come from that analysis. (#313)
- **Lines that lead to a repetition** — where the side to move is better,
  Stockfish's lines that come back to a position already on the board are
  listed apart, under "Leading to a repetition": the move rates better than a
  draw, but with best play the moves just shuffle. A setting under
  Maintenance → Engines → Stockfish. (#314, #320)
- **Arrows on the board** — on the Games and Analysis boards, orange arrows
  for the moves played most often (as many as cover three quarters of the
  games) and violet for every engine's strong moves, stronger the more engines
  agree; where a move is both, a violet core in the orange. Each with a
  checkbox above the board. (#318)
- **One-click moves** — on the editor, the Analysis board and the Games page
  board alike: click only the destination square and the piece that can go
  there moves — the most played in the database, else the one Stockfish rates
  higher, else its first-sight order, asked for as soon as the position is
  shown. The Games page board now takes moves by drag and by click too. (#317)
- **The engines keep running** while Reference or Games is shown: the Engine
  panel has a panel of its own below them on the Analysis page, always in
  view, and each engine a run/pause button on its tab. Paused engines show
  what the server has for any position. (#313)
- **Search further, recalculate, and go on where a search stopped** — ⟳
  discards what is known of a position and searches it again from scratch;
  +5 (+2M nodes for Lc0) searches further. On Linux and macOS Stockfish is
  frozen at its depth and by Pause rather than stopped, so searching further
  or running again goes on from where it was instead of climbing back from
  depth 1. A search runs while its panel is open (a heartbeat), with no fixed
  time cap. (#313, #321, #322)
- **The cloud engines are asked only in the opening** — up to a move number
  (20 unless changed): positions later in a game stay on your server, and the
  local engines analyse them. chessdb.cn and Lichess have cards of their own
  under Maintenance → Engines, with on/off switches. (#311)
- **Include engine games** on the Games and Players pages — the same switch
  as the Analysis page's, leaving TCEC and the like out of the lists and the
  move statistics. (#296, #326)
- **The Games page board has the Analysis board's menu** — analyse the line or
  the position on Lichess, copy the FEN. (#319)

### Changed
- **Settings on Maintenance → Engines save themselves** when a field is left;
  the server restarts an engine only for what its process is started with.
  (#316)
- **Stockfish and Lc0 are Auto or Off** — on Auto an engine is used when it is
  installed on the server, picked up without a restart. (#313)
- **Lichess's rate limit** — after a 429 the server rests as long as Lichess
  asks (a minute, longer after 429s in a row) and the panel counts down;
  Lichess's Replies & Strong columns are off unless switched on. (#323, #325)

### Fixed
- **Stockfish could hang on "Analysing…"** when the position changed just as
  it reached its depth; and engine processes now end with the server however
  it ends. (#321)
- **A newer search replaces the remembered one** for Lc0 by nodes — its depth
  is only the average length of its lines and could make a further search
  look shallower. (#313)

## [0.20.0] - 2026-09-26

### Added
- **Print a game, or save it as a PDF** — two columns on A4, the main line in
  bold and variations indented in brackets, the way a chess book sets it, with
  figurines if you like them. Diagrams are drawn where the game asks for one —
  a `[#]` in a comment, which is what ChessBase writes, or the new Diagram
  button while editing — in the board's own colours, with a mark for the side
  to move. "Print…" and "Export as PDF…" sit in the More menu; the dialog shows
  the pages as they will print and redraws them as you change an option, and
  Print hands them to the system's print dialog. (#265, #303, #304)
- **A PDF from LPDO reads back as its games** — the PGN travels inside the
  file, so an exported PDF can be added to the database like a PGN file.
  (#265, #303)
- **Print or export several games at once** — the Analysis board holds up to
  20 games, and its column of open games doubles as the list to print:
  reorder them with ▲▼, select some with Ctrl- or Shift-click, and print or
  export all or the selected ones, as one PDF or one PGN, from the More menu
  above the board. The Games and Players lists do the same for the games
  selected there, and open several in Analysis in one go. (#304)
- **Double-click or Enter opens a game in Analysis** from the Games and
  Players lists and from the Analysis page's Games tab. (#305)
- **The FIDE ID in a player's profile opens their FIDE page** in the browser.
  (#308)

### Fixed
- **The board no longer fails to draw** after every move ("The board failed to
  draw"): two boards on one page shared an element id. (#303)
- **Engine games stay hidden with the "Engine games" switch off** — the switch
  looked only at ratings above 3400, and weaker engines are rated like strong
  online players. Games the Lichess broadcasts tag as played by a BOT are now
  left out as well, and engines never appear among a move's "Played by" names.
  (#307)
- **"GM Magnus Carlsen" is Carlsen** — online platforms and some broadcasts
  write names with the title in front and sometimes a rating after, which made
  a separate player record beside "Carlsen, Magnus". The automatic player
  merge now joins such a record to the plain one when, without the title, it
  is that name as written or as "Firstname Lastname"; only when exactly one
  record matches, and never across two FIDE IDs. On one 13.9M-game database
  this merged 223 records into 217 players. (#306)
- **A player's FIDE section loads again** — it showed only "parse chart data"
  after FIDE changed its chart response, and the title read "—" for players
  FIDE lists with several titles ("GM WGM"). (#308)

## [0.19.0] - 2026-09-26

### Added
- **Play moves on the Analysis board without changing the game** — drag a
  piece, click square to square, click a move in the Reference list or take a
  line from the Engine panel, and the moves appear as a scratch line: like
  pushing the pieces around on a physical board without writing anything down.
  Any step back forgets it; "Keep as variation" writes it into the game, and
  "Edit game…" carries it into the editor, where Done saves it and Discard
  drops it — leaving you on the position you were looking at either way. (#297)
- **A "More" menu on the board and in both previews** — open the game where it
  was played when its PGN names an address, send the line or the position to
  Lichess for analysis (landing on the move you are looking at), or copy the
  PGN or the FEN. (#298)
- **Merge more than two player records at once** — one player reaches the
  database under many spellings ("Karpov, Anatoly", "Karpov, A..",
  "Karpov, A. (wh)"), and merging took exactly two at a time. Ctrl-click as
  many as you like, choose which record survives, and they merge in one go.
  The dialog warns before merging records that carry different FIDE IDs, and
  that warning has to be acknowledged. (#301)

### Fixed
- **Thousands of duplicate games are now recognised** — dedup required the date
  and the round to match exactly, but sources disagree about both: a broadcast
  copy is dated when the file was published, a Megabase export knows only the
  year, and a round can be "7" or "7.2". On one player's 4,115 games, 163
  duplicate pairs were being missed for these reasons alone. Matching now asks
  only that the date and round do not contradict each other; the players, the
  result and the moves must still agree exactly. A full pass over a 13.9M-game
  database finds 305,649 duplicates it could not see before. (#271, #300)
- **Broadcast games arrive with a date** — 99.7% of the games in a Lichess
  monthly broadcast archive carry no date of their own, so they showed nothing
  in the game list. They now take the archive's month ("2026-02-??"). (#300)
- **Imported games are stored with one spelling per move** — two programs write
  the same move differently: in the Nimzo-Indian after 1.d4 Nf6 2.c4 e6 3.Nc3
  Bb4 4.e3 O-O, ChessBase writes 5.Nge2 where others write 5.Ne2, because the
  c3 knight is pinned and only one knight can legally reach the square. Copies
  of one game that differed only in that could never be recognised as
  duplicates. Every move is now replayed as it is read and written the way the
  position calls for — disambiguation only where two legal moves compete, check
  and mate marks from the board, "0-0" as "O-O" — with comments, NAGs and
  variations untouched. This applies to games imported from now on; games
  already stored keep their spelling, and the remedy for those is a rebuild
  from sources. (#271, #302)
- **The scrollbar no longer covers the close ✕** on the Analysis page's column
  of open games, and external links are drawn consistently everywhere. (#298)

### Changed
- **A position's games are listed strongest first**, by both players' ratings
  added together, with the ratings shown after each name. Engine games (TCEC,
  via the Lichess broadcasts) are left out of the Reference and Games panels
  unless the "Engine games" toggle asks for them, and the Reference tab shows
  the strongest players who played each move. (#295, #298)
- **Previews show the game's details** — players with ratings and the result,
  then date, event, round and ECO — the same on the Players page and in
  Analysis. (#298)
- **Callers on the server's own machine no longer need the access token.** A
  server bound to the network still requires it from everyone else. On a
  multi-user machine this means any local account can reach the destructive
  endpoints, and behind a reverse proxy every request looks local — see
  docs/remote-server.md. (#299)

### Documentation
- **[Duplicate games and duplicate players](docs/duplicates.md)** — what LPDO
  removes by itself, what it refuses on purpose, how to merge player records
  that arrive under several spellings, and when a rebuild from sources is the
  only cure. (#271)

## [0.18.0] - 2026-09-21

### Changed
- **Game lists show the full date and the round** — the Players and Games pages
  showed only the year. They now show the date (as much of it as is known) and
  a Round column, and games played on the same day are listed in round order,
  newest first. Games whose exact date is unknown come after the dated games of
  their year, not before them. (#292)
- **Engine evals read the same way for both sources** — chessdb.cn scored moves
  for the side to move, so with Black to move a good move showed as positive,
  while Lichess showed it as negative. Both now show the eval from White's side:
  positive means White is better, negative means Black is better. (#292)
- **Lichess evals are colour-coded too** — only chessdb evals were. In both
  lists green now means the move is good for the player to move and red means
  it's bad, so with Black to move a good -0.40 is green. (#292)
- **The Players page brings back your whole view, not just the selected game** —
  the colour filters for player and opponent, the opponent, event and dates, and
  the move line you explored under them now come back too when you return to a
  player, after opening a game in Analysis or restarting the app. A player you
  open for the first time starts with a clean view instead of inheriting the
  previous player's filters. (#289)

### Fixed
- **The scrollbar no longer covers the close ✕ on the Analysis page** — in the
  column of open games, the scrollbar sat on top of each game's close button.
  The column now leaves room for it. (#292)

## [0.17.0] - 2026-09-14

### Fixed
- **The database no longer grows with every FIDE list refresh** — a refresh
  replaced the ~1.9M-player list by deleting it in place, and the database engine
  never reclaims deleted rows, so each refresh left the previous list (~29 MB)
  behind for good. Monthly that adds up slowly, but one install that had
  refreshed thousands of times had grown to 117.8 GB instead of ~12 GB. The list
  is now loaded into a fresh table and swapped in, and the space left by earlier
  refreshes is reclaimed once on the next start. The file keeps its current size
  and reuses that space; it doesn't shrink by itself. (#282)
- **A failed FIDE list refresh no longer empties the list** — the old list was
  deleted before the new one loaded, so a refresh that failed partway left no
  list at all until the next successful one, leaving name normalisation and
  FIDE-ID matching with nothing to work with. A failed or empty download now
  keeps the current list. (#282)
- **Replaying games no longer crashes the app with "Square width not found"** —
  each board sized itself from the space available minus a margin, so a
  squeezed board area (the notes panel dragged up, a very short window) could
  leave it with no size at all, and the chessboard library then failed on the
  next animated move and took the whole app down. Boards now keep a minimum
  size, the small preview boards no longer animate, and a board that does fail
  shows a "Redraw board" button in its place instead of crashing the app. (#283)
- **Game previews show every move again** — the preview on the Games and
  Players pages (and the related-game preview in Analysis) read moves with a
  stricter parser than Analysis, and it gave up on valid PGN with several
  comments in a row after one move, which is what Lichess broadcasts write on
  every move their engine flags as a blunder, mistake or inaccuracy. Those games
  showed "No moves" in the preview but all their moves in Analysis. Previews now
  read games the same way Analysis does, start from a set-up position when a
  game has one, and say "Couldn't read this game's moves" if a game really
  can't be read. (#286)
- **The Games page brings back the selected move again** — it saved which move
  you were on in the selected game, but reset it to the start every time you
  came back to the page. (#288)

### Changed
- **FIDE list refreshes say what triggered them** — the monthly schedule, the
  post-import maintenance pass, the app or the command line — in the activity
  log and the server's log. (#282)
- **The Players page remembers where you were** — each player's selected game
  and move come back when you return to them, after opening a game in Analysis
  or restarting the app. Leaving the page used to reset the selection. Filters
  aren't remembered per player, so a forgotten one can't hide some of their
  games later. (#288)

## [0.16.0] - 2026-08-15

### Added
- **"Prepare database" is now something you can run** — Maintenance → Database
  has a card that runs the whole pipeline in the right order (fetch FIDE IDs,
  normalise names, merge duplicate players, remove duplicate games, rebuild the
  position index). It is the same pass that runs by itself after an import, and
  the name the activity panel has always used for it — previously there was no
  way to start it by hand, only the six steps individually. Pressing it while
  other work is running queues it rather than refusing. (#255)

### Fixed
- **Duplicate players with the same name are now merged automatically** —
  automatic player merging only ever looked at FIDE IDs, so two records for one
  person with no FIDE ID between them stayed split forever. That also hid
  duplicate *games*: two games are only recognised as the same game when they
  name the same two player records, so every copy hanging off the second record
  survived deduplication too — the games list showed the same game twice and no
  maintenance step could clean it up. Player merging now also folds together
  records whose names match once capitals, commas and spacing are ignored — the
  same key the importer already identifies people by, so this restores an
  invariant rather than guessing. A name held by two *different* FIDE IDs is
  left untouched: those are namesakes FIDE distinguishes, and a merge cannot be
  undone. The merge keeps whichever record carries the FIDE ID, and refreshes
  every affected game count. Since this runs in the pass that follows each
  import, affected databases repair themselves on the next import — or straight
  away via Maintenance → Players → "Merge duplicate players — automatic".
  Duplicates that are spelled differently *and* have no FIDE ID still need the
  manual merge. (#266)
- **Merging players now re-opens their games for deduplication** — game
  deduplication pairs games on their two player records, so every verdict it
  reached while a person's records were split is stale. Its routine pass only
  looks at games it has not seen before, so the duplicate copies a merge had
  just exposed were never re-examined and survived indefinitely. Merging — by
  hand or automatically — now marks the kept player's games for another look.
  (#266)
- **Name normalisation runs before player merging, not after** — renaming a
  record to its FIDE-canonical spelling can itself produce a duplicate, when the
  new name is one another record already holds. With merging running first, each
  maintenance pass ended by creating duplicates that only the *next* pass would
  clean up. (#266)
- **A failed import no longer breaks the maintenance run that follows it** —
  "Merge duplicate players" (and deduplication) died with *"Cannot create index
  with outstanding updates"*, because a failure part-way through an import left
  the server inside a database transaction, and every later job inherited it.
  Worse, the failing step had already dropped the indexes it was about to
  rebuild, so they stayed missing and every player and game query fell back to a
  full scan. Transactions are now always closed on failure, and a maintenance
  run repairs a database left in this state instead of failing on it. (#255)

### Changed
- **Player merging can be previewed before it runs** — "Merge duplicate players
  — automatic" has a Preview button that lists every merge it would make (which
  record is kept, which are folded in, and whether a FIDE ID or the name alone
  linked them) and changes nothing. Merges cannot be undone, so a first run on a
  large database is worth looking at first — particularly the ones linked by
  name alone, the only ones that could be genuine namesakes. Also available as
  `chess-db players dedup --dry-run`. (#266)
- **The Maintenance tools are grouped by what they act on, and say what they
  do** — "Deduplication" was games deduplication, "Merge duplicate players" was
  the automatic one, and "Merge players" (on a different tab) was the manual
  one; all three names were guesses. They are now **"Remove duplicate games"**,
  **"Merge duplicate players — automatic"** and **"Merge two players —
  manual"**, and the tabs hold what their name says: **Database** (prepare,
  remove duplicate games, position index, soft-deleted games) and **Players**
  (fetch FIDE IDs, the two merges, normalise names, FIDE list, player reference
  file). Each tab opens with a line explaining the order its steps belong in —
  in particular that duplicate games are recognised through their two player
  records, so merging duplicate players comes first. The automatic merge now
  states that it only finds records sharing a FIDE ID, and points at the manual
  merge for the rest. (#266)
- **Enabling LAN access now says what else is needed** — after installing with
  "Allow other computers on this network to connect", Windows explains the three
  remaining steps: read the access token from an elevated PowerShell, enter it in
  the app (including on the server machine itself, which needs it too), and make
  sure the network is treated as Private. It also offers the setup guide. This
  was only in the component description, visible while hovering the row; the
  notice is skipped on silent and seamless-upgrade installs. (#247)
- **"Access denied" now tells you where the token is** — the Server connection
  card spells out how to read it: the exact command for this platform when the
  server runs on this machine, or all three possible locations when it is
  remote, plus the reminder that the file appears as the server starts. The card
  also no longer claims a server on this machine needs no token, which stopped
  being true when network access became possible. (#247)

## [0.15.5] - 2026-08-09

### Security
- **The access token is no longer readable by other users on a Windows server**
  — it inherited `C:\ProgramData`'s permissions, which grant every local account
  read access. The file now carries an explicit permission set for
  administrators and the service account only (matching `0600` on Linux), and
  existing token files are tightened when the server restarts. Reading the token
  on Windows now needs an elevated PowerShell, as the setup guide describes.
  (#247)

### Fixed
- **Windows: the database server no longer fails to register on upgrade** — when
  the previous service could not be removed immediately, the installer adopted
  the outgoing entry: the server ran, so the upgrade looked fine, but it was
  excluded from the boot sequence and disappeared after the next restart. The
  installer now waits for the old service to be gone before registering the new
  one. (#247)
- **Windows: upgrading over a server that refuses to stop no longer breaks the
  install** — it hung, then failed with "Error opening file for writing". The
  installer now stops the service forcefully as a last resort, and says when a
  reboot is needed instead of failing cryptically. (#247)

### Documentation
- **[Running the server on another machine](docs/remote-server.md) covers
  Windows properly** — how to read the access token from an elevated PowerShell,
  why an ordinary one is refused, marking the network as Private (per network,
  so a laptop's Wi-Fi needs it separately from a dock) and how to verify the
  server really listens on the network. Plus troubleshooting for the common
  "works on the server machine but not from another computer" case, where a
  successful ping proves nothing. (#247)

## [0.15.0] - 2026-08-08

### Added
- **The server can run on a different machine** — point the client at it under
  Maintenance → Others → Server connection (reachable even while disconnected).
  A server listening beyond this machine requires an access token, generated
  beside its database on first start; requests without it are rejected. The
  default stays exactly as before: local server, no token, nothing to
  configure. (#247)
- **Windows installer: LAN option** — "Allow other computers on this network to
  connect" (off by default) makes the service listen on the network and adds a
  private-profile firewall rule; the choice is remembered across upgrades.
  Linux/macOS servers opt in with `LPDO_BIND=0.0.0.0` (or `--bind`). (#247)
- **CLI: `--host`/`--token`** (or `$LPDO_HOST`/`$LPDO_TOKEN`) to drive a remote
  server; an unreachable remote fails clearly instead of silently using a local
  database. (#247)
- **Honest connection states** — a wrong or missing access token shows an
  amber "Access denied" badge and an explanation (not a green "Online" with
  cryptic per-panel errors); while disconnected, the Maintenance tools are
  replaced by one clear message plus the Server connection card, and the
  activity panel says the server is unreachable instead of "Loading…". An
  unreachable remote address gets a checklist and a link to the setup guide.
  (#247)
- **Docs: [running the server on another machine](docs/remote-server.md)** —
  setup per platform, where the token lives, and encrypted access via
  Tailscale/WireGuard or an SSH tunnel. The LPDO protocol itself is
  unencrypted: trusted local networks only, never the open internet. (#247)

### Fixed
- **A merged-away player's id can no longer be handed to a new player** — ids
  were reused after "Merge players", so a stored reference (the selected or
  recent player) could silently rebind to someone else and list a stranger's
  games under the wrong name. Ids are now retired permanently, the client
  re-checks its stored players whenever the database changes underneath them,
  and a manual merge is applied atomically. Existing databases are protected
  immediately on upgrade. (#249)
- **Profile card no longer shows "Server error 500" during a first import** —
  a configured player whose games haven't landed yet now shows zeros until
  they do.

## [0.14.18] - 2026-08-07

### Changed
- **Long jobs report where the time went** — a guarded index rebuild now shows
  the snapshot's size and duration ("Safety snapshot created (12.1 GB in
  2m 19s).") and the indexing time separately ("Indexing complete. 7,109,634
  games indexed in 5m 38s."), so the activity panel's single "took" is no longer
  an unexplained lump.
- **Copying the database shows real progress** — the multi-minute snapshot used
  to sit on a frozen indeterminate bar; it now reports bytes copied against the
  database size.
- **The nightly update says what it did** — "Update complete: 12,043 new game(s)
  from 2 of 3 source(s)." instead of a bare "Database update complete", and a
  feed download reports files fetched (and any skipped as unreadable).

### Fixed
- **The result of a guarded job is no longer overwritten by housekeeping** — the
  activity row showed "Safety snapshot removed." in place of the actual outcome,
  because that line was logged after the job reported its result.
- **"Rebuild from scratch" no longer claims it can't be cancelled** — it has
  been cancellable for a while (a cancelled rebuild is finished by the next
  "Update index" run); only the label said otherwise.

## [0.14.17] - 2026-08-07

### Fixed
- **Windows: the pre-rebuild safety snapshot works** — it always failed with
  "Could not create safety snapshot … used by another process (os error 32)",
  so the crash guard for index rebuilds and large imports was silently absent
  on Windows while printing that line on every heavy job. A byte copy of the
  live database is impossible there (DuckDB holds an exclusive lock on the
  file), so the snapshot is now taken *through* the open connection when the
  copy fails. Costs about two minutes on a 12 GB database and only affects
  rare, user-initiated heavy jobs — first-run setup skips snapshots entirely,
  so first-run timings are unchanged. (#246)

## [0.14.16] - 2026-08-07

### Changed
- **Position indexing commits ~25× less often and reads the games table once
  instead of ~140 times** — one transaction per 50k-game window (each commit is
  a WAL flush, the dominant cost on Windows) and fixed id-window paging in
  place of repeated tail-scans. On Windows the daemon also raises itself to
  Above Normal priority. Measured on the same 7.1M-game database: a full
  rebuild went from **2h 48m to 5m 38s** on Windows (~30× faster) and from
  4m 28s to **3m 07s** on Linux — closing a 36× platform gap to 1.8×. (#245)
- **Windows installer: full Client / Server / CLI component model** — the GUI
  is now a real optional component (server-only or CLI-only machines install no
  GUI, and a GUI-only install skips the chess-db binary entirely — it talks to
  a server over HTTP); the command-line component controls the PATH entry, with
  proper descriptions on the components page. (#67)
- **The Maintenance page shows what you're running** — a footer with the GUI
  version, the server version, and the API contract, so a client/server
  mismatch is visible at a glance.

### Fixed
- **The daily update no longer loops for hours after the scheduled time** — the
  refresh threshold is local wall-clock but the last-run stamp was written in
  UTC, so on (e.g.) UTC+2 every feed stayed "due" from 04:00 until 06:00 and
  the whole pipeline re-ran back-to-back. Long-standing; exposed by the full
  activity history in 0.14.15.
- **"Server offline" now recovers by itself** — the client retries every few
  seconds while disconnected (the daemon needs a moment to open a large
  database after an install or reboot); previously one failed check pinned the
  offline banner for up to 30 minutes.
- **Upgrades no longer race the running service** — the installer now waits for
  the Windows service to fully stop (up to 60s) before replacing its files,
  instead of failing with "Error opening file for writing".

## [0.14.15] - 2026-08-06

### Fixed
- **First-run setup on Windows is hours faster** — the "Merge duplicate
  players" step dropped from ~45 minutes to ~30 seconds (and from ~3 minutes to
  ~6 seconds on Linux). Root cause, found via CLI benchmarks on the real
  database: updating an ART-indexed column pays a per-row incremental index
  delete+insert (~4,600× slower than the same update without the index), so the
  player merge and game dedup now drop the affected `games` indexes and
  bulk-rebuild them afterwards. Game deduplication and name normalisation
  roughly halved on Windows too; feed imports run ~2× faster via a larger WAL
  checkpoint threshold. Position indexing improved ~3× on Windows (further work
  tracked in #244). (#244)
- **A fatal "Failed to delete all rows from index" during first-run dedup no
  longer invalidates the database** — collection reassignment avoids the
  composite-key upsert that corrupted the index, and the orphan sweep rebuilds
  `game_collections` instead of row-deleting from it (which also repairs a
  previously-corrupted index). (#244)
- **Interrupted manual imports no longer leak multi-GB `upload-*` spool files**
  — the daemon sweeps them from its data directory at startup.

### Changed
- **Source syncs show as separate Download and Import tasks** — each feed
  refresh (wizard, Sources page, daily scheduler) enqueues a Download + Import
  pair with individual durations in the activity panel, instead of one combined
  "Sync" entry. (#244)
- **The activity panel keeps the whole session's history** — the Recent list no
  longer trims to the last 8 entries; the panel scrolls through every job since
  the daemon started.
- **Windows: upgrades are seamless** — installing a newer version no longer
  asks about uninstalling the previous one or about application data (whose
  checkbox could delete the database mid-update); it updates in place, keeping
  all data. Same-version repair and downgrades keep the interactive flow.
- **Windows: the installer offers a components page** — the background database
  server (Windows service) is now an optional, default-on component, and
  `chess-db.exe` is added to the system PATH. (#67)

## [0.14.10] - 2026-08-03

### Added
- **Collection filter on the Players page** — the same collection selector from
  the Games filters rail now appears on the Players page, scoping the player
  search (and the selected player's games and opening explorer) to a chosen
  collection. (#219)

### Changed
- **Home "My games" opens your player, not a collection** — the quick link now
  scopes the Players view to your configured profile player only, instead of
  also filtering by a "My games" collection that may not exist. It's disabled
  until a profile player is set, with a hint to configure one.

### Fixed
- **Importing a folder works again** — selecting a folder in the Add-games
  dialog failed with "not a file"; the client now expands the folder into its
  PGN / `.zip` / `.zst` / `.7z` files and imports each. (#236)
- **Recent players list drops stale entries** — opening the Players view now
  reconciles the Recent list against the database, removing players that were
  merged or purged and collapsing duplicate rows that resolve to the same
  player.

## [0.14.5] - 2026-08-01

### Added
- **Collection filter in the Games filters rail** — pick a collection to
  restrict both the game list and the opening explorer to it (or "All
  collections"); the explorer's popularity stats now respect the selected
  collection too, matching the game list. (#219)
- **Lichess analysis settings** — a ⚙ popover in the Lichess panel to toggle the
  chessdb-style Replies/Strong per-move fetches on or off (off gives plain
  Stockfish lines with no child-position requests) and to choose how many lines
  to show (3/5/8/12); both persist, letting you dial Lichess request volume
  down. (#221)

## [0.14.1] - 2026-07-31

### Changed
- **Faithful Lichess power-move marks** — the `!`/`?` marks now use chessdb's
  real, measured constants: a three-tier scale (`!` best, no mark within ~0.05,
  `?` beyond), plus a lost-position gate that marks everything `?` once the best
  move is clearly losing so the opponent isn't implied to have good options.
  (#221)
- **Steadier, lighter Lichess requests** — outbound requests are throttled per
  source, the top-move Replies/Strong fan-out is capped at 5, and cloud evals
  are cached for 24h with a reload (⟳) button to refresh on demand. (#221)

### Fixed
- **Lichess rate-limit poison** — bursts of per-move fetches were tripping
  Lichess's 429, and the daemon cached that as "unknown", so even popular
  positions (including the start position) wrongly showed "not in Lichess's
  cloud" for the whole cache window; non-answers (429/5xx/parse failures) are no
  longer cached. (#221)

## [0.14.0] - 2026-07-31

### Added
- **Cloud engine in the Games engine panel** — analyse the explorer's current
  position against chessdb.cn (crowd evals) or Lichess/Stockfish, toggled per
  source and persisted; unknown positions offer a "Request analysis" queue.
  (#221)
- **Multi-move lines you can click into** — each candidate renders as a single
  move-plus-continuation line with the eval right-aligned; every move in a line
  is clickable and jumps to the position after it. chessdb top moves get
  Stockfish-style continuation lines. (#221)
- **Power-move Replies/Strong for both sources** — each move gets a quality mark
  by eval loss, with Replies (opponent's legal moves) and Strong (how many are
  near-best) shown for chessdb and brought to Lichess/Stockfish. (#221)
- **Deepen and watch for deeper analysis** — queue a position for further
  chessdb crowd analysis and watch it in the background; when a deeper result
  lands you get an in-app notification and the panel refreshes live. (#221)
- **Copy FEN** — a button below the board flip control copies the current
  position's FEN to the clipboard. (#221)
- **Games-page state persistence** — the Games page restores your last analysed
  line, cursor, applied filters, rail state, and selected game when you leave
  and return, surviving a restart. (#221)

### Changed
- **Lichess/Stockfish is the default engine** — it gives deep, real Stockfish
  evals for popular positions as the better first impression; chessdb stays one
  toggle away, and an explicit switch still persists. (#221)

## [0.13.1] - 2026-07-30

### Added
- **APT repository for easy Linux updates** — released `.deb` packages are now
  published to a signed APT repo on GitHub Pages, so after a one-time setup
  Linux users can update with `apt update && apt upgrade`. (#216)

### Fixed
- **Upgrading from pre-0.5.0 builds no longer errors** — `lpdo-cli` now takes
  over `/usr/bin/chess-db` from the obsolete monolithic `lpdo` package and
  removes it automatically instead of failing with a file conflict. (#216)

## [0.13.0] - 2026-07-30

### Added
- **New Analysis workbench** — a top-level Analysis tab for working across
  several games at once: one mini-board tab per open game, the active game as a
  fully editable board (comments, NAGs, graphical annotations, notation),
  reference-DB moves and related games that follow the current position
  (transposition-aware), and resizable panels throughout. Open a game via "Open
  in Analysis" from the Games or Players lists. Open tabs and the active tab
  persist across restarts. (#220)
- **Players page analysis layout** — the Players view now shows the full
  analysis mosaic (position board, opening explorer, game list, mini board, move
  list) scoped to the selected player, with a collapsible player list, and shows
  the player's name in the game-list header even when the list is collapsed.
  (#219)

### Changed
- **Export warns about unsaved edits** — exporting a game while the moves editor
  has unsaved changes now asks you to confirm first, offering to save via Done
  so the edits are included.

### Fixed
- **Faster, cancellable position-index rebuild** — the incremental index pass no
  longer re-scans the multi-million-row positions table on every batch, turning
  a multi-hour job back into roughly three minutes, and a cancel is now honored
  mid-batch instead of requiring a server restart. (#212)
- **PGNs page collapse toggles and dividers respect light mode** — they used
  hardcoded dark colors and stayed dark; they now follow the active theme.
- **Lichess Broadcast shows the real publish date** — the "Latest" date now
  comes from the newest file's actual Last-Modified time instead of a synthetic
  start-of-month placeholder.

## [0.12.0] - 2026-07-29

### Added
- **New Games analysis layout** — the Games page is reorganized into a six-panel
  analysis board showing everything at once: position board with opening
  explorer, DB move stats, game list, and a read-only mini board plus move list
  for the selected game. Panels are resizable with drag handles that persist
  their sizes, and a collapsible filter rail (players, colour, event, year) sits
  on the left. The explorer and the selected game are independent, so exploring
  moves no longer clears the selected game. (#219, #222)

### Changed
- **Unified board navigation and move lists** — both boards use the same
  ⏮ ‹ › ⏭ controls, move lists are scrollable and clickable, focused move lists
  respond to ←/→ and Home/End, and the game list uses aligned columns you can
  drag to resize (widths persisted). Future moves are no longer greyed out.
  (#219)

### Fixed
- **Mini-board move animations are correct** — pieces no longer overshoot to
  double distance and snap back; each board now has a unique id and explicit
  sizing so react-chessboard animates the right squares. (#219)

## [0.11.0] - 2026-07-28

### Added
- **Games page** — a new database-wide game browser: search the whole database
  without picking a player first, with Player 1 / Player 2 autocomplete, event
  and year-range filters, and infinite scroll. It includes an always-on opening
  explorer that shows move statistics over all matching games and filters the
  list to games reaching the current position.
- **`chess-db --system` flag and empty-database hint** — `--system` resolves the
  database path to the server's system-service database so you can read it while
  the daemon is stopped, and a stderr hint now points there when a local command
  would otherwise show a confusing "0 games". (#214)

### Changed
- **Opening explorers now number their moves** — the Games and Players explorers
  prefix each move-stats row with its move number (White "N.", Black "N...").
- **`search games --moves-stats` is now proxyable** — it works while the daemon
  holds the database lock, proxied to the server's `/position/moves` instead of
  returning "not proxyable". (#213)

## [0.10.0] - 2026-07-27

### Added
- **Open large and compressed PGN files locally** — a new DuckDB-free engine
  opens huge PGN files (including `.zip` / `.zst` / `.gz`) instantly, with a
  header index that grows while you browse, an LRU cache so flipping between
  files is instant, and header search/replay. Validated on an 11M-game / 12 GB
  database. (#104)
- **`.pgn` file association** — double-clicking a `.pgn` (or `.pgn.gz` /
  `.pgn.zst`) file opens it in LPDO's PGN browser; registered as a handler so
  ChessX/SCID and other apps keep working. (#104, #210)
- **Job timestamps and durations in the activity panel** — recent jobs show when
  they finished and how long they took, and a running job shows its elapsed
  time. (#170)

### Changed
- **Offline network jobs pause and retry instead of failing** — downloads and
  syncs that fail because the machine is offline now pause and offer "Retry now"
  rather than erroring, using a cluster/network dependency-ordered queue so
  unrelated local work no longer stalls behind a paused job. (#206)
- **Clearer sync completion message** — reports the actual number of games
  imported (with thousands separators) instead of a vague "preparing the
  database in the background".
- **Home "preparing" banner shows overall progress** — the bar now climbs across
  the whole pipeline instead of resetting as each task finishes.

## [0.9.3] - 2026-07-26

### Added
- **Feeds now import every game with no date cutoff** — TWIC and Lichess pull
  all games from each issue (a weekly/monthly issue can carry games dated in an
  earlier period); only Ajedrez still caps at 2012-12-31. The coverage timeline
  still draws each feed from roughly its first-issue date.

### Changed
- **Much faster deduplication** — duplicates are now matched by move fingerprints
  in SQL and removed set-based, with no per-game PGN parsing; on a
  heavily-overlapping dataset a dedup run drops from minutes to seconds. The
  longer (more complete or annotated) copy is kept as the survivor.
- **"Latest update" per source shows the newest published item** — rather than
  the last imported one, so it no longer counts backwards during an initial
  import or sticks on the oldest month.

### Fixed
- **Player game counts refresh after deduplication** — removing duplicate games
  no longer leaves a player's total overstated. (#205)

## [0.9.2] - 2026-07-26

### Added
- **Enabling a feed starts an immediate sync** — turning on TWIC or Lichess
  Broadcasts kicks off a download and import right away instead of waiting for
  the scheduler's next tick, and the enabled state stays responsive even while
  another source is still importing. (#195)
- **Ajedrez has a one-shot "Download & import" action** — the deep-history base
  uses a single download-and-import button (with licence acknowledgment) instead
  of an enable/disable toggle, is excluded from the daily scheduler, and re-runs
  import only the parts not yet imported. (#196)
- **Configurable daily update-check time** — set one time for all feeds to be
  checked for updates, with a readout of the next check and the FIDE-list
  refresh status. (#194)
- **Per-source metrics on each source card** — each card shows its own latest
  item, date, and games imported, replacing the aggregated Home and Maintenance
  blocks. (#197)
- **Incremental/Full switch for manual deduplication** — the Maintenance
  deduplication panel lets you re-check every game (Full) or only games added
  since the last pass (Incremental).

### Changed
- **Deduplication is incremental and unified into one maintenance pass** — a
  `deduped` marker lets a run examine only games added since the last pass, and
  identity-first maintenance (resolve FIDE, dedup players, normalise, dedup
  games, index) now runs once in the background for every source.
- **Deduplication matches the same game across differently-annotated sources** —
  a game shipped as bare SAN by TWIC now matches its Lichess broadcast copy
  (with eval/clock comments and NAGs) via a canonical move comparison; the
  manual "Run deduplication" re-checks all games to clean up copies earlier
  passes missed.

### Fixed
- **Sync progress bar no longer sticks at 100%** — the bar switches to an
  indeterminate animation during an import's initialization instead of lingering
  at the download stage's final 100%.
- **Source enable/disable state survives navigation** — toggling a feed while
  another is importing no longer reverts the toggle after switching pages and
  back.
- **FIDE card reflects background refreshes** — the player-list card updates its
  last-refreshed date and due status after a scheduled or post-sync refresh,
  without needing a manual page reload.

## [0.9.1] - 2026-07-25

### Added
- **First-run setup resumes after a restart** — if the machine is shut down
  while the initial database load is still running (the deep-history Ajedrez
  download is large), the daemon now continues where it left off on the next
  start instead of dead-ending and forcing a full re-download. A progress-aware
  cap stops a genuinely stuck load from retrying forever. (#134)
- **Per-source update metrics** — the Home screen shows a "Latest updates" list
  (each enabled source's most recent item, date, and games), and the Maintenance
  page groups the same numbers per source under "By source". Replaces the
  TWIC-only "latest issue" readout. (#176)

### Changed
- **Enabling/disabling a source is immediate** — it's applied at once instead of
  queuing behind a running import, so it no longer piles up duplicate entries in
  the activity panel. Disabling a source also cancels its in-flight sync, and the
  coverage timeline updates the moment a source is turned off. (#191)
- **Ajedrez import shows real progress** — one continuous bar across all files
  with a "file N of M" label and a cumulative game count, instead of a frozen
  indeterminate spinner. (#189)
- **The Home profile picker is disabled until the database is ready** — on a
  fresh or still-importing database it shows a short explanation rather than a
  name search that can't match anyone yet. (#122)

### Fixed
- **Re-syncing Ajedrez no longer duplicates imported parts** — stopping and
  restarting the import used to multiply the "issues" to import (2 files × 3 runs
  = 6) and re-import the same games; registration is now idempotent. (#191)
- **Re-enabling a previously-used source works from the toggle** — it no longer
  sits disabled behind the acknowledgment gate. (#191)
- **A stale first-run marker on a populated database is safe** — it no longer
  skips the pre-operation safety snapshot or risks an auto-delete; the daemon
  clears it on startup. (#143)

### Security
- Updated `quinn-proto` to 0.11.16 (fixes a high-severity remote memory-
  exhaustion advisory) and `serde_with` to 3.21.0 (fixes a serialization panic).
  Also bumped `tauri` to 2.11.5, TypeScript to 7, and the GitHub Actions group.

## [0.9.0] - 2026-07-25

### Added
- **Redesigned first-run wizard** — setup is now two clear steps: pick a
  deep-history base (the free Ajedrez Data archive, or an empty database) and
  choose which live feeds to follow (TWIC and/or Lichess Broadcasts). Each
  source is included only if you explicitly tick "I accept these terms", with an
  "About & licence" link to the source's own page. The bring-your-own-Megabase
  path was dropped in favour of this simpler, licence-clear flow.
  (#123, #124, #127, #130, #148)
- **Automatic quality-based date cut-offs** — sources are seeded with windows
  that stitch the best available data together with no manual tuning: Ajedrez up
  to 2012-12-31 for deep history, TWIC from 2013-01-01 (~99% FIDE-identified
  from there), and Lichess Broadcasts from 2020-01-01 (the earliest available).
  You can still widen or narrow any window on the Sources screen. (#148)
- **Backup to a remembered folder** — the Backup panel keeps a backup folder
  (type a path or pick one with Browse) and reuses it, so repeat backups don't
  re-prompt; each file is named by date and collection. (#121)

### Changed
- **Clearer Sources & coverage** — date windows read in plain English
  ("up to 2012-12-31"), the coverage timeline is ordered by start date with the
  deep-history band on top, and each source links to its home page. Activity
  entries name the source being downloaded or imported.
- **Player deduplication shows real progress** — the merge-apply pass reports an
  advancing percentage instead of an indeterminate bar, while keeping the
  set-based speed. (#172)

### Fixed
- **Backup lands where you can open it** — backups are streamed to your chosen
  location (the hardened daemon can't write your home directory itself), and
  "Reveal in file manager" now opens the actual saved file. (#121)
- **Cancelling a large single-file import works** — cancelling an Ajedrez import
  now stops promptly at a safe point instead of running to completion; the
  interrupted archive is left unimported so a re-sync finishes it cleanly. (#157)
- **Collection list stays current** — the player-filter Collection dropdown and
  Home tiles refresh as background imports finish, instead of showing a stale
  count until the next poll.
- **Home statistics no longer flash** during an import.

## [0.8.0] - 2026-07-24

### Added
- **Identity-first maintenance pipeline** — after a large import (or first-run
  setup), the database is prepared in a single coalesced pass that runs in the
  right order: fetch missing FIDE IDs → merge duplicate players → normalise
  names → deduplicate games → build the position index. Weekly feed syncs run a
  lighter pass. Each step appears as its own job in the activity panel. (#167)
- **Manual maintenance tasks** — the Maintenance → Databases tab now offers each
  of these to run on demand: Fetch missing FIDE IDs, Merge duplicate players,
  Normalise player names, Deduplicate games, Position index, and Update FIDE
  list. (#160)
- **Job cancellation** — long-running jobs (imports, indexing, deduplication)
  can be cancelled and stop cleanly at a safe point; queued jobs can be cancelled
  before they start and leave the queue immediately. (#157, #140, #161)

### Changed
- **Updates are governed by Sources, not a global toggle** — enabling a
  reference source (TWIC, Lichess Broadcasts) opts it into automatic background
  refresh; if you enable nothing, nothing runs. The redundant "Automatic
  updates" schedule and the "Additional databases" importer were removed from
  Maintenance (use Add games for imports). The FIDE player list refreshes
  automatically about once a month, independent of feeds. (#160)
- **Merging duplicate players is now near-instant** — reworked from a per-player
  loop into a set-based operation (seconds instead of tens of minutes on a large
  database). (#172)
- **Clearer background progress** — import jobs end with a meaningful summary
  (games imported, into which collection) instead of "Import complete"; steps
  whose duration can't be measured (index rebuild, snapshot, game-count update)
  show an animated "working" bar instead of a stuck 100%; longer text no longer
  truncates to a single line. (#171)

### Fixed
- **Recent players opened the wrong player's games after a reimport** — the
  "Recent" list now re-resolves each player against the current database (by FIDE
  ID or name) instead of trusting a stored id that a reimport invalidates. (#178)
- The setup wizard's "I own a commercial database" step no longer shows two
  competing primary buttons. (#175)
- Import logs show a readable date window ("games dated up to 2024-08-01")
  instead of a cryptic `…..2024-08-01`. (#174)

## [0.7.0] - 2026-07-24

### Added
- **Large PGN import (Megabase-scale)** — the GUI now streams big PGN uploads to
  the daemon instead of failing at the 100 MB limit, accepts compressed
  `.zip`/`.zst`/`.7z` inputs, and runs the import in the background behind a
  non-blocking dialog. Large imports use the fast bulk path and defer duplicate
  detection to a single background pass. (#154)
- **Honest background progress** — the activity panel now shows a real
  byte-based percentage, an estimated time remaining, and the importing filename
  for long jobs, and shows queued work as "queued" with its position rather than
  "Running… 0%". (#158, #128)
- **Local FIDE-based name resolution** — player-name normalisation works from an
  official FIDE player list that the server downloads and refreshes automatically
  each month, entirely locally. Forward resolution canonicalises names for
  FIDE-tagged players; reverse resolution (`chess-db players resolve-fide`)
  assigns FIDE IDs to FIDE-less sources (e.g. Ajedrez) by single-exact name
  match, leaving ambiguous names unresolved. Replaces the previous online cache
  service and per-player scraping. (#162, #152)
- **Clean-slate commands** — `chess-db reset [--caches]` deletes the database
  (and, with `--caches`, downloaded source archives) for a fresh start, refusing
  while the daemon holds the database; `chess-db serve --fresh` wipes before
  serving.
- **Reference-source overlap analysis (CLI)** — new read-only tooling to measure
  how much two reference sources duplicate each other, so an installed deep base
  (e.g. Ajedrez) can inform a date window for a weekly feed (e.g. TWIC). See
  issue #142 and `scripts/twic-ajedrez-cutoff.sh`.
  - **`chess-db sources overlap --a <col> --b <col> [--by month|year|none] [--json]`** —
    reports, per date bucket, how many games in collection A already have a
    duplicate in collection B (using the exact `games dedup` match rule), with a
    coverage percentage.
  - **`chess-db sources items <key> [--limit N]`** — lists a source's tracked
    items (e.g. TWIC issues, or the Ajedrez base/increment files) with
    publication dates, download/import status, and each item's **imported-game
    count and game-date span**, to map a chosen cut-off date back to a starting
    issue number and see what date range each file actually covers.
  - **`chess-db sources fide-coverage [--collection <name>] [--by year]`** —
    reports the share of games with both / one / neither player FIDE-identified,
    plus distinct-player coverage; FIDE ID is the reliable cross-source join
    key, so this judges whether a source can back deep-history dedup.
  - **`chess-db search games --collection <name>`** — restrict search/count to a
    collection (works locally and via the daemon proxy).
  - **`chess-db sources sync --skip-dedup --max-position-depth <N>`** — sync a
    source without duplicate detection and/or without building the position
    index (both are unnecessary overhead for large bulk sources and for overlap
    measurement; `--max-position-depth 0` disables indexing).
- **`LPDO_DATA_DIR`** — set this environment variable to relocate all of
  `chess-db`'s data (database, TWIC zips, backups) from the default `~/.chess-db`
  to a chosen directory. Used by the packaged servers to keep data under a system
  path (Linux `/var/lib/lpdo`, Windows `C:\ProgramData\LPDO`); unset behaviour is
  unchanged.
- **Linux apt packages** — the release now also builds three `.deb`s so the GUI,
  server, and CLI can be installed separately: **`lpdo`** (the GUI; it bundles
  `chess-db`, so it `Provides`/`Conflicts`/`Replaces: lpdo-cli` and
  `Recommends: lpdo-server`, meaning `apt install lpdo` pulls the full desktop
  set), **`lpdo-server`** (the daemon as a systemd *system* service running as
  the `lpdo` user, data under `/var/lib/lpdo`), and **`lpdo-cli`** (the `chess-db`
  binary on `$PATH`). The AppImage is unchanged (portable, per-user
  `~/.chess-db`). Windows/macOS installers are unchanged.
- **CLI works while the server is running** — when the `lpdo-server` daemon is up
  (and holds the database), long-running `chess-db` commands (download, import,
  import-pgn, index-positions, games dedup/cleanup, players normalise/import/export,
  backup) now **proxy to the daemon over HTTP** and stream the same progress,
  instead of failing on the database lock. Falls back to direct access when no
  daemon is running. New `--local` (force direct), `--remote` (force proxy), and
  `--port` / `$LPDO_PORT` flags; Ctrl-C cancels the remote job; `--json` output is
  unchanged.
- **CLI edits work while the server is running too** — the quick game/player
  edit commands (`games soft-delete`/`restore`/`set-visibility`/`add-collection`/
  `remove-collection`/`set-moves`/`set-headers`/`delete`/`purge`, `players merge`/
  `merge-by-name`/`set-fide-id`) now proxy to the daemon's existing endpoints,
  with the same confirmation prompts.
- **CLI reads work while the server is running too** — `status`, `search games`,
  `search players` and `games show` now proxy to the daemon and render the same
  output. With this, essentially the whole CLI works whether or not the daemon is
  running (the only exceptions: `search games --moves-stats` and the admin-only
  `players dedup`/`update-game-counts`/`apply-corrections`, which need `--local`).
- **Background activity view** — a new indicator in the header expands into a
  panel showing the daemon's whole job pipeline: the active job, the queue
  behind it, and recent finishes, across every job type (source syncs, the
  scheduled update, and manual maintenance like dedup/index/backup). Background
  work runs on the daemon even with the app closed, so this is its always-visible
  home; running, interruptible jobs can be cancelled from here.
- **Enabling a source imports it automatically** — turning a source on in
  Maintenance → Sources no longer requires pressing "Sync now". The daemon's
  scheduler picks up enabled-but-not-yet-synced sources on its next tick (~1 min)
  and runs the import in the background, even with the GUI closed. "Sync now"
  remains as an optional manual trigger; a sync that fails or is cancelled is not
  auto-retried, while one interrupted by a restart resumes.

### Changed
- **Phased source syncs** — a source sync now runs Download → Import (fast) →
  visible maintenance (deduplicate, build position index, normalise), mirroring
  the Megabase/upload flow, with each phase shown as its own job in the activity
  panel instead of a hidden tail that left the bar stuck at 100%. Post-import
  maintenance is coalesced to run once after all pending imports drain. (#163,
  #147, #131)
- **Backups are now zip-compressed** — `chess-db backup` (and the GUI's Backup
  action) write a timestamped `.pgn.zip` (a single deflated `.pgn` entry) instead
  of a plain `.pgn`. PGN is text, so this typically shrinks backups several-fold;
  `.zip` opens natively on every OS, and the file re-imports through the existing
  zip reader. Games are streamed straight into the archive rather than assembled
  in memory first.

### Removed
- **Name-normalisation cache service** — the optional self-hosted cache service,
  its build-time API key (`CHESSVAULT_NORMALISE_API_KEY`), and per-player
  `ratings.fide.com` scraping are removed. Normalisation is now fully local
  against the downloaded FIDE list. (#162)

### Fixed
- Import/sync progress no longer appears "stuck at 100%": the deduplicate, index,
  and normalise tail now runs as its own visible jobs. (#147)
- An interrupted source sync no longer leaves the source recorded with zero
  imported items. (#163)

## [0.5.2] - 2026-07-23

### Added
- **Filter game searches by collection** — `search games --collection <name>`
  restricts results to a single source's collection, available locally, through
  the daemon proxy, and on the server. (#144)
- **Reference-source overlap diagnostics** — new read-only CLI commands to judge
  how much two sources duplicate each other before importing: `sources overlap`
  (per-bucket duplicate counts and coverage), `sources items` (each tracked
  item's dates, import status, and game-date span), and `sources fide-coverage`
  (how many games and players carry FIDE IDs). (#142)

### Changed
- **Bulk-import mode is chosen by download size, not item count** —
  coarse-grained sources like Lichess monthly packages, and single multi-GB
  PGNs, now correctly take the fast bulk path instead of appearing stuck at 100%
  on the slow inline one. (#146)
- **A freshly synced source is searchable right away** — the position indexing
  and player normalisation that a large sync defers now run immediately after
  it, instead of waiting for the next daily update. (#146)

### Fixed
- **Adding games from a file or paste works against the hardened daemon again** —
  the GUI now uploads the PGN content itself rather than a path the sandboxed
  system daemon can't read under your home directory or `/tmp`. (#153)

## [0.5.1] - 2026-07-23

### Added
- **Multi-source import with a Sources catalog** — the database can now be built
  from a curated catalog of sources beyond TWIC, including the Lichess
  Broadcasts monthly feed and the Ajedrez OTB deep-history archive, each managed
  from a new Sources screen with enable toggles, an attribution acknowledgment,
  and a configurable per-source game-date window so sources partition the
  timeline instead of re-importing overlapping games. (#40)
- **Onboarding wizard rebuilt around the multi-source model** — a simple
  populate-vs-empty choice with a deep-history option, and a first-run pipeline
  that imports and prepares the database as a visible background queue with a
  live readiness banner. (#98, #109)
- **Background auto-sync and an activity dashboard** — enabling a source is
  enough; the daemon picks it up and syncs it in the background (even with the
  GUI closed), and a header activity panel shows the whole job pipeline with the
  ability to cancel running work. (#99)
- **The CLI works while the daemon is running** — long-running jobs, quick edits,
  and read/query commands now transparently proxy to the daemon over HTTP
  (previously every command failed on the database writer lock), falling back to
  direct access when no daemon is running. (#58)
- **Cross-platform system-service installers** — a Windows installer that sets up
  the server as a service and puts the CLI on PATH, a signed and notarized macOS
  `.pkg` that registers a launchd daemon (plus a `chess-db service` command), and
  a Linux apt package family split into `lpdo` / `lpdo-server` / `lpdo-cli`.
  (#65, #67, #68)
- **`chess-db --version`** — the CLI now reports its version instead of erroring
  on the flag. (#77)

### Changed
- **Backups are compressed** — `backup` (and the GUI Backup action) now writes a
  timestamped `.pgn.zip` instead of a plain `.pgn`, typically several times
  smaller, opening natively on every OS and round-tripping back through the
  importer. (#91)
- **Large PGN imports stream instead of loading the whole file into memory** —
  memory is now bounded by the parse batch rather than the file size, so a
  multi-GB import no longer spikes memory by the file's size. (#95)
- **Position indexing is fast by default and crash-safe** — the fast path is now
  guarded by a safety snapshot; the CLI's `index-positions` runs fast by
  default, with the old `--fast` opt-in replaced by an opt-out `--safe`. (#139)
- **Fresh installs no longer import the same games twice** — Ajedrez and TWIC
  ship complementary default date windows that dovetail at their coverage
  boundary instead of both importing the full span. (#126)

### Fixed
- **The daemon recovers from a database invalidation instead of staying dead
  until restart** — a fatal DuckDB error now triggers an in-process reconnect,
  so the server keeps serving rather than requiring a manual `systemctl restart`.
  (#82)
- **The GUI no longer creates a hidden second database** — it is now a pure
  client of the OS-managed system daemon rather than spawning its own embedded
  server against a separate data directory. (#79)
- **A single corrupt archive no longer fails an entire feed sync** — bad items
  are skipped with a warning and summarised at the end, and stay unimported so a
  re-sync retries them, instead of flipping the whole sync to failed. (#133)
- **Add-games surfaces import failures** — a failed submission now shows an
  "Import failed" banner instead of silently reappearing the button and looking
  like a no-op. (#132)
- **Upgrading the CLI package restarts the server** — `lpdo-server` is now
  restarted when `lpdo-cli` is upgraded, so it runs the new binary immediately
  instead of the old one until the next reboot. (#120)

## [0.4.0] - 2026-06-21

Player merge in the app, a reorganised Maintenance screen, and a smarter
server-owned auto-updater.

### Added
- **Merge duplicate players in the app** — combine a full-name record and a
  surname-only one (or any two duplicates of the same person) into a single
  player. Start it from a player's profile (**Merge…**), by **Ctrl/Cmd-clicking
  two players** in the list, or from **Maintenance → Merge players**; all games
  move to the player you keep.

### Changed
- **Home screen shows the latest TWIC issue instead of a count** — the Database
  panel's TWIC tile now displays the most recently imported TWIC issue and its
  publication date (e.g. `#1649 (2026-06-15)`) rather than a tally of imported
  issues. The old count also included local PGN imports; the new figure is the
  latest real TWIC issue. Publication dates are read from the TWIC index and
  backfilled on download.
- **Maintenance "Additional databases" import matches the setup wizard** — the
  bare path text field is replaced by the wizard's import UI: a file/folder
  picker and a collection chooser. Both entry points now look and work the same.
- **Maintenance screen grouped into tabs** — the tools are split across
  **Databases**, **Players** and **Others** tabs (with the database overview
  pinned above) so the screen is no longer one long crowded grid.
- **Player reference file: export + a file picker for import** — the *Player
  reference file* card can now **export** your normalised players to a
  date-stamped CSV (e.g. `20260621-players.csv`) in a chosen folder, with a
  *Reveal in file manager* shortcut. The import path now has a **File…** picker
  instead of only a plain text field.
- **TWIC "Download from issue" is consistent across the wizard and Maintenance** —
  the Maintenance TWIC card now has the same starting-issue field as the setup
  wizard, and the value is shared between the two places (set it in one, it
  carries over to the other).
- **Automatic updates run at a time you choose, plus "Run update now"** — instead
  of firing at whatever time the last run happened to land, the daily update now
  runs at a clock time you set (e.g. 02:00) via a time picker in *Maintenance →
  Automatic updates*, and a **Run update now** button triggers it on demand with
  live progress. Catch-up after downtime still applies: a missed run fires when
  the server next starts.

### Fixed
- **TWIC download no longer re-fetches already-imported issues** — the download
  step only checked whether the local zip file was present, so a pruned zip cache
  made it re-download every past issue (hundreds of MB) even though they were
  already imported. It now skips any issue already imported in the database.
- A foreign key that a from-scratch position-index rebuild added to the index
  could make player merge (and game edits / soft-delete) fail on large databases
  with a "game_id … still referenced" error — DuckDB performs updates as
  delete+insert. The constraint is now removed automatically on startup (a
  one-time migration), and rebuilds no longer add it.
- **Automatic-updates status no longer sticks at "(running…)" after a restart** —
  if the server is restarted mid-update, the scheduler now reconciles the
  orphaned `running` state on startup (marking it `interrupted`) instead of
  leaving it stuck until the next due run.
- **Maintenance database tile no longer conflates local imports with TWIC** —
  the *TWIC issues* figure now counts only real, imported TWIC issues; local PGN
  imports (Megabase, Bundesliga, …) are shown as a separate **Local imports**
  stat, and **Latest TWIC** replaces the old *Downloaded*/*Imported* pair. The
  old counts mixed in local imports and TWIC ids that were registered but never
  downloadable, making the tile look inconsistent (e.g. 904 vs 853).

## [0.3.0] - 2026-06-12

Annotated PGN import.

### Added
- **Import keeps annotations** — PGN import now preserves comments, NAGs and
  variations (and ChessBase `[%cal]`/`[%csl]`/`[%eval]`/… directives) instead of
  flattening games to their main line, so your own annotated games keep their
  analysis. ChessBase's bulky whole-game `[%evp]` eval profile is dropped.
  Applies to newly imported games — games already in your database are left as
  they are, and re-importing under the default duplicate policy skips them, so
  it won't refresh them with annotations.

### Changed
- Updated to **Tauri 2.11** and applied dependency **security updates**
  (rustls-webpki, tar, and related crates).

## [0.2.0] - 2026-06-05

A major upgrade to the move editor.

### Added
- **macOS (Apple Silicon) build** — a signed and notarized `.dmg` for
  `aarch64-apple-darwin` now ships alongside the Linux and Windows installers,
  so it opens on macOS without a Gatekeeper warning. (Added to this release
  after the initial publish.)
- **Lossless editing with variations** — playing an alternative move mid-game
  offers **New variation**, **New main line**, or **Overwrite**
  (ChessBase/Lichess-style); the full move tree is preserved on save.
- **Promote / demote variations** and **delete-from-here**.
- **Comments** on moves and positions.
- **NAGs** for moves (`!`, `?`, `!!`, `?!`, …) and positions (`±`, `=`, `∞`, …),
  shown in the move list and round-tripped through PGN.
- **On-board NAG badge** — the move's glyph is drawn on the destination square,
  chess.com-style.
- **Graphical annotations** — **Ctrl+click** for a circle, **Ctrl+drag** for an
  arrow, in Green/Red/Yellow/Blue plus Magenta/Cyan/Orange; stored as standard
  PGN `[%cal]` / `[%csl]` tags.
- **Game-end / final-position analysis.**
- **In-app update notifier** — checks GitHub Releases on launch and shows a
  dismissible banner with *What's new* and *Download* links when a newer version
  is published. Notify-only: updating stays a manual reinstall, so it never
  conflicts with `apt`/`dpkg`.
- **CI: auto-generated release notes** — the release workflow fills each draft's
  body with a changelog from the commit log since the previous tag (without
  overwriting hand-written notes).

### Changed
- Aligned the view/edit move readout and last-move highlight.

### Removed
- Local dev helper scripts from the repository.

## [0.1.1] - 2026-06-04

### Added
- Wizard: the TWIC **Import** button appears only once the download completes.

### Changed
- Wizard: index positions with `--fast` (appender) to avoid an indexing hang.
- Indexing progress is reported per sub-chunk (no more 0%-until-done bar).
- CI: ship the NSIS `.exe` only; dropped the Windows `.msi`.

### Fixed
- chess-db: detect physical RAM on Windows so the DuckDB `memory_limit` is sane.
- Windows: suppress console windows for spawned chess-db subprocesses.
- Normalise: throttle cache-apply progress events (fixes a laggy progress bar).
- Wizard: disable **Back** while an operation is running.

## [0.1.0] - 2026-06-03

Initial public release — a cross-platform desktop chess database.

### Added
- Tauri desktop app with a chess-db sidecar (TWIC import, DuckDB-backed
  position search, player/tournament prep).
- Setup wizard with fast bulk database import.
- Release CI producing Debian/Linux (`.deb`, `.AppImage`) and Windows (NSIS
  `.exe`) builds, with the name-normalisation cache-service key baked in.

[Unreleased]: https://github.com/specure/lpdo/compare/v0.28.0...HEAD
[0.28.0]: https://github.com/specure/lpdo/compare/v0.27.1...v0.28.0
[0.27.1]: https://github.com/specure/lpdo/compare/v0.27.0...v0.27.1
[0.27.0]: https://github.com/specure/lpdo/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/specure/lpdo/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/specure/lpdo/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/specure/lpdo/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/specure/lpdo/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/specure/lpdo/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/specure/lpdo/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/specure/lpdo/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/specure/lpdo/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/specure/lpdo/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/specure/lpdo/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/specure/lpdo/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/specure/lpdo/compare/v0.15.5...v0.16.0
[0.14.20]: https://github.com/specure/lpdo/compare/v0.14.18...v0.14.20
[0.14.18]: https://github.com/specure/lpdo/compare/v0.14.17...v0.14.18
[0.14.17]: https://github.com/specure/lpdo/compare/v0.14.16...v0.14.17
[0.14.16]: https://github.com/specure/lpdo/compare/v0.14.15...v0.14.16
[0.14.15]: https://github.com/specure/lpdo/compare/v0.14.10...v0.14.15
[0.14.10]: https://github.com/specure/lpdo/compare/v0.14.5...v0.14.10
[0.14.5]: https://github.com/specure/lpdo/compare/v0.14.1...v0.14.5
[0.14.1]: https://github.com/specure/lpdo/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/specure/lpdo/compare/v0.13.1...v0.14.0
[0.13.1]: https://github.com/specure/lpdo/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/specure/lpdo/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/specure/lpdo/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/specure/lpdo/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/specure/lpdo/compare/v0.9.3...v0.10.0
[0.9.3]: https://github.com/specure/lpdo/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/specure/lpdo/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/specure/lpdo/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/specure/lpdo/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/specure/lpdo/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/specure/lpdo/compare/v0.5.2...v0.7.0
[0.5.2]: https://github.com/specure/lpdo/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/specure/lpdo/compare/v0.4.0...v0.5.1
[0.4.0]: https://github.com/specure/lpdo/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/specure/lpdo/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/specure/lpdo/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/specure/lpdo/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/specure/lpdo/releases/tag/v0.1.0
