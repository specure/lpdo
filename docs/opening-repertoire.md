# Opening repertoire

The **Repertoire** page organises the openings you play as **books** and
**chapters**, loosely the shape of an opening course: a book for a course or a
topic ("Najdorf for Black", with the colour you play it from and, if you like,
its author and a link to the course), chapters for its sections, each chapter
one tree of lines with variations and comments. The books are in a panel on
the left, the selected book's chapters in a panel beside it (« folds either
away to a strip, as the Players page's list), and the chapter being studied
is on the right, with the Boards page's own layout — board, move
list, Reference, Games and Lines, the engines — so switching chapters, or
books, stays on the page. The design is in
[design/opening-repertoire.md](design/opening-repertoire.md); this is how it
is used.

## Books and chapters

The ⋯ beside *Books* holds **New book…**, **Import…** and **Restore from
backup…**. **New book…** asks for a name, the author (optional) and the
colour. Under the list, the selected book's details: its author, colour,
chapter and line counts, the link to the course (a click opens it) and your
notes. Its ⋯ menu has **Edit…** to change them (or **F2**, when the books
were clicked last — after a click among the chapters, F2 renames a chapter), **Rearrange books** (or **M**) to put
the books in order (drag one to its place, ▲ ▼, or ↑ ↓ for the one selected;
**Done**, Enter or Esc when it is right), **Export PGN…** for all its chapters as one file, and
**Delete…** to delete it with its chapters. The author
goes into the chapters' PGN as `[Annotator]`.

**Import…** makes books again from a PGN LPDO exported — a
book's (Export PGN…) or a backup of them all (Maintenance → Backup →
Repertoire books, a `.pgn.zip`; a zip is read as it is, each `.pgn` in it
as if picked on its own): each as a new book, with its name, colour, author,
link, notes and active switch, its chapters in their order with their
names, lines, comments and switches — never added to the book that happens
to be selected. A PGN from elsewhere becomes one new book named after the
file (its colour from an `[Orientation]` tag, else White). Exported PGN
carries the book in tags of LPDO's own (`[LpdoBook]`, `[LpdoBookColor]`,
`[LpdoBookAuthor]`, `[LpdoBookUrl]`, `[LpdoBookNotes]`, `[LpdoChapter]`, …),
which other programs ignore.

**Restore from backup…** puts the repertoire back as a backup holds it (the
`.pgn.zip` from Maintenance → Backup, or a PGN backup): after a warning that
says how many books and chapters go, every book here is deleted and the
backup's books are made instead. It happens at once or not at all — a file
that is not a backup of the repertoire (no books exported from LPDO in it),
or cannot be read, leaves the books as they were.

A chapter is added to the selected book in one of three ways, from the ⋯
above its chapters:

- **New empty chapter** — it opens on the board with its name ready to type over — then play the lines in with *Edit lines…*;
- **Paste PGN…** — a PGN with several games becomes several chapters, named
  from their headers (a Lichess study exports its chapters this way;
  otherwise the players, or the event);
- **Import PGN files…** — the same from PGN files, one or several at once: each file
  becomes a chapter (or a chapter per game, for a file of several), named
  from its headers or else after the file.

The rest of that ⋯ works on the chapter on the board: rename it
(or press **F2**),
export it as PGN, delete it. **Rearrange chapters** there (or **M**, after a click among the chapters) puts the list in
a mode for ordering: drag a chapter to its place, or move it with ▲ ▼ (or
**↑** / **↓** for the chapter on the board), and **Done** (or Enter, Esc) when it is right. Every chapter
starts from the initial position.

**Rename chapters…** there renames many at once, by find and replace over
their names — to take out the book's name repeated in each, for instance,
which is what *Find* starts with. Every chapter's new name is shown before
anything changes; the spaces, dashes and colons a removal leaves at either
end are trimmed, and *Regular expression* allows patterns (`^\d+\s*` for a
leading number).

**Remove FENs from comments** there (or **in all chapters**) deletes the
FEN strings courses exported from other tools leave in the text
("…reminiscent of the King's Indian rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR
w KQkq - 0 1 1.d4 Nf6…"); the rest of each comment stays as written. It
counts them first — "25 FEN codes will be removed", per chapter — and
removes them when you say so; "No FEN codes found" otherwise.

Chapters can be **selected** as in a file manager: a click selects one (and
puts it on the board; then **↑** / **↓** put the chapter before or after it
there — the books' list likewise, after a click among the books; a click on
the board gives the arrows back to its lines), **Shift-click** the range
from the one clicked last,
**Ctrl-click** one more or one less. With several selected, a bar under the
book's name — it stays in view while the list scrolls — offers **Merge…**,
**Rename…** (or F2) and **Delete…** for just those (the ⋯ has them too);
**×** or **Esc** drops the selection.

**Merge chapters…** there folds several chapters into one — the same
section imported twice, or split over several files. Tick the chapters
(Shift-click ticks every chapter from the one clicked last) and **Merge**: the topmost keeps its name, its place and its main line, and
takes in the others' lines and comments; they are deleted after. A move it
lacks is added as a variation where it branches off; a comment, line intro
or move mark (!, ?, …) it lacks is taken over, arrows and circles are
joined, and a move switched off in any of them stays off. Where both have a
comment and they differ, a window lists each such place with the versions
side by side: keep one, or both one after the other — or pick a chapter's
version for all of them at once.

**Note each line's chapter at its end**, ticked in the merge window, adds
the chapter a line came from to its last move's comment — "… (Theory 3D:
#24)" — the topmost chapter's lines included. Where a line of one chapter
is continued by another's, the first name stays where its line ended; where
several end on the same move, they are listed together, "(A, B)".

### Model games

Some courses come with **model games**: complete games, annotated, that show
the ideas of the course — the plans, the pawn structures — rather than its
lines. A book keeps them under its chapters, in a list of their own
(**Model games**, folded away with ▸ when not wanted). They are not part of
the repertoire: no switches, they count in no line, statistics or "your
games", and they are never merged or analysed.

The ⋯ above the chapters adds them: **Paste model games…** or **Import model
games…** — every game of the PGN becomes a model game, with its own headers,
comments, arrows and marks, named from its headers (a Chessable export puts
the game in `[White]`: "Kasparov – Short, Linares 1990"). A chapter imported
by mistake is made a model game with **Make it a model game** (or, several
selected, **Make N model games**); the model games' own ⋯ makes one a chapter
again. They are opened, renamed (F2), deleted, rearranged (M) and selected
(↑ ↓, Shift-click) as the chapters are; **Reverse the order** turns the list
round at once (courses often list the newest game first).

Games with comments of their own — text, arrows or marks — are listed as
**Model games**; games without (courses call them reference games) under
**Reference games**, a list of its own that works the same way. Nothing to
choose: a game moves between the two as comments are added to it or taken
out. Clock times and evaluations a broadcast leaves in a game are not
comments.

Each model game shows its **result** at the right of its row — Chessable's
exports leave it out, `*` — and a click there sets it: 1-0, 0-1, ½–½ or `*`.
The result goes into the game's `[Result]` and after its last move, as PGN
has it. Exported books carry their model games, marked `[LpdoModelGame "1"]`
with their own headers, so **Import…** makes them model games again; other
programs read them as ordinary annotated games.

A model game **prints** as a game in Boards does: with one on the
board, the board's **More** menu has **Print…** and **Export as PDF…** — the
pages shown before they leave, two columns, the comments in italics, a
diagram wherever a comment asks for one (`[#]`) — or, with **A diagram at
every comment, arrow or marked square, and wherever variations branch off**
ticked, after every such move and before every move that has alternatives,
the arrows and ringed squares drawn on the board — the players,
ratings, event and date from the game's own headers. A course's export puts both players in
`[White]` — "Yilmazyerli, Mert vs. Dolgun, Can (Ayvalik Petro, 2022)", "Wesley
So – Magnus Carlsen, chess.com 2017" — and the course's name and the day of
the export in `[Event]` and `[Date]`: the page then sets White and Black each
on a line of their own, with the event and the year the line names, and
prints neither the course's name nor that date. With more than one game in the list,
the same menu has **Print all model games…** and **Export all model games as
PDF…**, and — several selected in the list (Ctrl-click, Shift-click) —
**Print the N selected…**: one document, in the list's order, titled with
the book's name (the title can be changed in the dialog). The list's own ⋯
has the same commands. Each game's diagrams are drawn the way its board
stands — from the book's side unless the board was turned. Reference games
print the same way; chapters do not.

## Active books and chapters, and switching lines off

The checkbox on a chapter marks it **active** — part of the repertoire you are
playing now. A chapter switched off keeps its lines, ready to be switched on
again. The checkbox on a book does the same for the whole book: off, none of
its chapters count, whatever their own checkboxes say, and they keep them for
when the book is switched on again.

Within a chapter, a line can be switched **off**: "not in my repertoire from
here". In the **Lines** tab each line has an **off** button at its end (and
**on** to undo), which switches it off at the move where it branches. **Off:
my sidelines** above the lines does it for all your second choices at once:
wherever you have more than one move in the chapter (11.Nxf4, and 11.gxf4?!
as a variation), the first stays on and the others are switched off — your
opponent's alternatives stay on, as they are what you need to know. **All
on** switches every line back on. The move and everything below it stay in
the chapter, greyed, and count as inactive — for an alternative you are not
following for now, or a variation you play differently from another book. The switch is kept in the chapter's PGN (a
`[%rep off]` tag in the move's comment), so it survives export and import.

## Studying a chapter

Click a chapter and it is on the board, turned to the book's colour.
Everything Boards offers for a game is there for the line: the **Reference** tab with how often each move is played from
the position, the **Engine** panel with the evaluation and lines, the move
list with the chapter's variations and comments (a ⋔ marks a move where
alternatives branch off).

The **Lines** tab lists the chapter's lines in reading order — the main
line, then each variation — each written out whole, from move 1: the moves
it shares with the line it branches off greyed, its own moves in black;
off ones greyed, marked "off". Click a line and the board is on its
branching move — or click any move in it, a greyed one too, and the board
and the move text go to that move. On the board, **→** steps through the
line and stops at its end, **End** goes to the end of the line the board is
on, and **↑ ↓** go to the previous and next line — the way to replay a
chapter on a physical board.

**Edit lines…** opens the editor: play moves on the board (a new move mid-line
asks whether it is a variation or the new main line), add comments and marks,
promote or demote variations, delete from a move on. **Done** saves the
chapter.

## Analysing chapters for practice

**Analyse chapter** and **Analyse all chapters**, in the ⋯ above the
chapters, prepare chapters for practice: for every position, how often the
database's games reached it and the moves played there with their share and
score. It runs in the background on the server, with its progress and a
Cancel above the chapters; a chapter takes a few seconds. Nothing is
analysed by itself: run it again to bring a chapter up to date after
editing it, or after many new games came into the database.

Your own games in a chapter's positions — how often, your wins, draws and
losses from there, your performance, and the moves you played — are not
part of the analysis: they are looked up each time (a fraction of a
second), so a game you add counts at once. They count your games with the
book's colour (a Black repertoire, your games as Black), from the last 12
months — the period is set on the Maintenance page, **Repertoire** tab
(0 for all). Your player is the one set on the Home page.

**Your games** show beside each chapter — when your player is set on the
Home page (otherwise its line count): how many of your games went into it,
your score (green from 55%, red up to 45%) and your performance rating (with
three rated opponents or more); a chapter's tooltip has its line count. A game counts for a chapter when it reached
a position only that chapter has in the book, by any move order — in a Black
book usually White's move that sets the chapter apart, 3.Nd2 for the
Tarrasch — so your older games in the line count too, even when you
deviated straight after (an earlier 3...c5 under a 3...a6 chapter: "you
deviated at 3...c5"). A position several chapters share counts for none of
them. An overview chapter (shown in italics: an introduction, a
quickstarter, an overview) counts no games: it goes over moves the other
chapters have, so a game that only went through them — 1.d4 Nf6 2.c4 e6,
then 3.Nc3 into the Nimzo of another book — is not this book's. Above the chapters, **The
whole book** has the same columns for the games the chapters have, each
counted once — a game that left the book before reaching any chapter is
not among them; pick it, as a chapter, and the My games tab lists them all,
each with the chapter it went into, a click putting that chapter on the
board. The same period and
colour as everywhere: your games with the book's colour, from the last 12
months (Maintenance → Repertoire).

The **My games** tab, beside Lines when a chapter is on the board, lists
those games for the chapter — newest first, both players and the result
(green when you won, red when you lost), the event and the date — and how
far each followed it: to the end of a line, or where it left the chapter
and who left it ("you deviated at 8...b6", in red, or "your opponent
deviated at 5.Bf4"). A click puts the board on that position and previews
the game under the list — at the move that left the chapter — as the Games
tab does; a double-click opens the game.

A ✓ beside a chapter in the list shows it was analysed (its tooltip says
when) — the database's figures and Stockfish at the ends of the lines both
done; it appears as each chapter is finished, the server's own analysis
included, with the page open. In another colour when its positions changed
since — moves added or removed; editing a comment, removing FENs or
reordering variations does not count. In the **Lines** tab, a line the analysis lacks is marked "not
analysed"; the header says how many are.

## Drilling a chapter

**Drill**, beside a chapter's **Edit lines…**, practises it: the opponent's
moves are played — chosen at random by how often they are played — and you
enter yours on the board (click the piece, then its square, or drag). A wrong
move shows the book's move with the database's figures ("The book move is
c4 — 7% of games, scores 55%") and an arrow; you then play it. The lines are
the most played first, until they take in a share of the games that stay in
the chapter (**Lines**: 50, 75 — the default — 90 or 100%).

Only your main moves are asked: where the chapter gives you a second move of
your own (14.Qxc7 beside the main 14.Rxb4), its line is not drilled — at each
of your turns there is one move to know.

Each of your moves is a card, the same in every chapter and book it turns up in:
answered right it comes back later and later (1, 3, 7, 14, 30, then 60 days),
missed it comes back in the same session. Only what is due is asked: a move you
know and is not due is played by itself, quickly, so a line starts where there
is something to practise.

### Difficult moves

A move you miss **three times after learning it** — a miss once you had it
right, a day later or more; misses while it is still new, or again in the
same session, do not count — becomes a **difficult move**: it goes into the
book's backlog, and the moves due leave it to the backlog. The server works
this out from all your answers, so moves you have been missing are
difficult from the start. The book's line shows how many it has ("3
difficult · 12 due · 5 new"), and so does each chapter's.

Each round of a book's **Study** begins with up to 10 of them, the longest
in the backlog first, whether due or not — in two steps. **Look**: each
move's position with the book's move as a green arrow and the move you keep
playing there as a red one; you play the book's move — it is played on the
board, and half a second later the next one comes. ⏮ ◀ ▶ ⏭ (and ← → on the desktop) step through the whole
line, from the start past the move to the end of the chapter's main
continuation, the tabs following; **Back to the move** returns to it. The
look step has the drill's tabs — **Line**, **Tree**, **Comments**,
**Engine**, **Moves** (how often the move is played and how it scores, the
book's other moves, your other books', your games) and **Session**.
**Test**: the same moves in a shuffled order, each line played from the
start up to it, the tabs hidden. Right at the first answer, a move is
**cleared**: out of the backlog, it starts again as a newly learnt move —
asked the next day, then 3, 7, 14… days on — and two more misses put it
back. A miss counts, and the move stays in the backlog for the next round;
it is shown, you play it, and it is asked again at the end of the test
(that answer moves nothing). Then **Review these moves** goes through them
again in the order they were tested — with the tabs, ‹ and › from move to
move, ⏮ ◀ ▶ ⏭ through each one's line, each marked cleared or missed — and
**Continue** goes on with the round's moves due and new ones. The **Log**
counts them in the book's Study ("4 difficult (3 cleared)"); the review
reminder does not count them. The drill says "Your move — a difficult one"
when a chapter's drill asks one.

At a miss the trainer keeps the move you played. The next time it tells you
the habit: "The book move is Bb5. You have played Bc4 here 2 times." The
phone's **Log** says how many difficult moves you have.

A move you have not met yet is **new**: it is shown first — the book's move
with an arrow, and how it stands among the moves played there (the most
played or a rare one, a surprise for the opponent, with each move's share and
score), which you play — and asked a little later in the
same session, then on the schedule. A day takes in only so many new moves,
across the whole repertoire (**New per round**, in a chapter's drill a day's: 5, 10, 15 — the default — 25 or
all); when they are
used up and the session is done, **Learn 15 more today** adds more, and the end
of the session says how many are left ("71 new left in these lines — about 5
days at 15 a day"). Moves due again are always asked. **Keep drilling** goes on
regardless of the schedule.

A line where you missed a move stops at its end, shown as text with the miss
in red, for one of two:

- **Test again** — the same moves from the start: the opponent's played, every
  one of yours asked, nothing of the line shown. A miss counts, as in the
  drill: the move comes back sooner, and the session counts it (once a move);
  a move right moves nothing on — you saw it a moment ago.
- **Review the line** — step through it yourself: **⏮ ◀ ▶ ⏭** under the board
  (on the computer the arrow keys, Home and End), a swipe on the phone — to
  the left a move on, to the right a move back — or a move tapped in the
  line's text (at the line's end too, to start there). Nothing is asked;
  under the board the chapter's comments, and how each move stands among the
  moves played in its position: the three most played with their share and
  score, the line's move marked ("1…e5 — 2nd most played", "rare — 3% of
  games"), from the database's figures the chapter carries — on the phone too,
  offline. Where the chapter branches, the line's move shows as a green arrow
  and the chapter's other moves there as blue ones (the three most played;
  the rest listed under the board) — a move tapped there reviews that one
  instead. Where the book drew its own arrows and circles they show too, in
  their colours; where it has both, **Arrows: Book · Moves** picks which —
  the book's first, then whichever you chose last. At the end, Stockfish's
  evaluation (below).

Or **Next line** — at the end, or any time during either. **The last line: ↺
Test again · Review** does the same for the line just done at any time. (On
the phone the comments come with a chapter saved as a file, or sent with
**Include the chapter's comments** ticked in **Send to phone…**; the trainer's
list says which: "with comments" or "no comments".)

The drill's **Engine** tab shows Stockfish's evaluation of the position on the board —
"Position evaluation: +0.35 · Stockfish 19, depth 24", wherever it is in the line. The ends of the lines are
worked out on the computer: **Analyse chapter** (or **Analyse all chapters**)
evaluates the end of every line with the server's Stockfish, in the
background, to the depth set under Maintenance → Repertoire (**Stockfish at
the ends of the lines**: 24 by default, a few seconds a position; 0 for none).
Positions already evaluated as deep are not done again; while the Engine panel
analyses, the job waits. A position Stockfish cannot take to the depth in
2 minutes keeps the depth it reached, and the job says so ("1 stopped short").
A line that ends in checkmate or stalemate has nothing to evaluate; the drill
says so at its end. Send or save the chapter for the phone after the
analysis, for the phone to have the evaluations.

Any other position without an evaluation — the end of a stretch you are
learning, say — can be evaluated from the phone: **Evaluate on the server** in
the drill's **Engine** tab asks the server's Stockfish, the same way and to the
same depth as the ends of the lines (it waits while the Engine panel on the
computer analyses; up to a minute or two). The evaluation is kept on the
server, where every chapter reaching the position finds it, and in the chapter
on the phone, offline from then on. Evaluations the Engine panel keeps come to
the phone too: a chapter's figures carry Stockfish's evaluation of any of its
positions, not only the ends of its lines. It needs the server reached (the
trainer synced with it).

You need not start it: the server analyses the chapters of the active books
by itself — a chapter new or with its moves changed, once nobody has changed it
for 15 minutes — one at a time, never beside another job, Stockfish at a lower
priority. The first time it goes through every active chapter, which takes a
while; then only the ones you change. **Analyse chapters in the background** under
Maintenance → Repertoire switches it off, or sets the minutes. The Activity
panel shows it as **Background analysis of a repertoire chapter**, naming the
chapter, and keeps the chapters analysed this way, one after another, as a
single entry — **Background analysis of 12 repertoire chapters**; **Show all**
lists them.

### On the phone

The **LPDO Trainer** is the same drill on your phone, offline:
<https://specure.github.io/lpdo/trainer/>. Open it once in Safari (or
Chrome), then **Share → Add to Home Screen** and use it from there — on an
iPhone only that keeps its data reliably. Everything stays on the phone: no
account, nothing sent anywhere.

To send it a chapter: **Send to phone…** in the chapter's ⋯ menu shows it as
a moving QR code; tap **Scan** in the trainer and hold the camera on it until
the bar is full — a few seconds, longer with the comments (the dialog says
about how long); no network is involved. Hold the phone so the code fills the
square; the line under the bar says how the reading goes (how often a picture
finds a code — low means too far, at an angle, or a glare).
**Maintenance → Repertoire → Sending to the phone** sets the codes — bytes a
frame, frames a second, the code's size; 400, 10 and 560 px by default — on
this computer, and **Test with the phone…** tries them: the trainer knows the
test, keeps nothing, and shows how long the reading took, how many of the
frames shown it caught, and what to change. Or **Save for
phone…** saves `<book>-<chapter>.lpdo.json`: get the file onto the phone
(mail, a cloud drive, a cable…) and open it in the trainer with **File**.
Sending a chapter again replaces it there and keeps what you have learnt.

**Linked to your server**, the trainer needs neither: your active books'
chapters come by themselves, and the phone and the computer keep one
schedule. The phone reaches the server through
[Tailscale](remote-server.md#https-for-the-phone-trainer-tailscale-serve) —
an `https://….ts.net` address. **Server** in the trainer takes the address and
the server's access token (on the server machine:
`sudo cat /var/lib/lpdo/.chess-db/access-token`), tries them, and keeps them.
Then the trainer syncs when it opens, after each drill or review, and on
**Sync**:

- your answers given on the phone go to the server, and the cards — merged
  with the computer's — come back; the cards the phone kept before go to the
  server once (where the server has history for a move, that stays);
- the chapters of your active books come as they now are — a chapter changed
  on the computer (a variation promoted, a move added) is fetched again; one
  switched off or deleted leaves the phone; chapters sent by QR code or file
  stay as they are. In a book, **Manage chapters** (above its chapters; **Done**
  to end) lists its chapters left out too, greyed, among the others: a tick takes one in (on the computer too) and the sync brings
  it; unticking a chapter leaves it out — an introduction, say — and it
  leaves the phone, what you learnt kept. The ticks are sent to the server
  together on **Done**, then one sync (**Cancel** drops them);
- the drill's settings (**Lines**, **Cut rare ends**, **New per round**) are one
  for the phone and the computer;
- each book has its **Study** here too.

Without a connection the trainer drills as before; the answers wait for the
next sync. Where a book's move changed, the move comes as new, and the drill
says so: "Changed: the book now plays 14.Qxc7 here — you knew 14.Rxb4."

The trainer opens on your books — White's, Black's or both — each with its
**Study**; tap one for its chapters, in the book's order. **☆** makes a
chapter a favourite: **★ Favourites**, above the books, lists them from
every book. The same **☆** beside a book's **Study** makes the book a
favourite, and **★ Favourites only**, beside White / Both / Black, shows just
those books.

### The review reminder

**Server → Review reminder → Turn on** (the trainer on the home screen, iOS
16.4 or later; allow its notifications) has your server tell you when the
books the list shows (by its colour and **★ Favourites only**) have **45 or
more learnt moves due for review between them** — what **Study all** would
review, each move once; new moves and difficult ones do not count. The moves
are those on your **Lines**. The server counts them every 15 minutes; the
notification gives the total and each book's share ("52 moves to review —
Catalan 30, Najdorf 22"); tapping it opens the trainer. The app's icon shows
the total as its badge. You are told once, and again only after the books
were studied below 45.
**Send a test** sends one at once.

The message goes from your server through Apple's push service (Web Push),
encrypted for the phone — Apple sees that a message went, not what it says.
The server needs to reach the internet for it; it keeps its own push key
beside the database (`push-key`).

## Studying a book

On the computer your progress is kept by the server: every answer, whichever
drill it came from, and from it each move's schedule — one schedule for the
whole repertoire. (The cards the desktop drill kept before are brought over
the first time you drill.)

**Study** on a book's row in the chapters' list — beside the book's moves
difficult, due today and still new, each move once ("3 difficult · 23 due ·
15 new"; shown only when there is something to study) — drills the book's
active chapters (those the phone syncs) as one, in **rounds**:

1. **Difficult moves** — up to 10 of them, looked at, then tested (see
   *Difficult moves*).
2. **Moves due** — up to three times **New per round** of them (45 at 15),
   the difficult ones apart, the most overdue first, whichever chapter they are in: each chapter in
   turn asks its share, the others' moves played by themselves on the way.
   A move in several chapters is asked once.
3. **New moves** — up to **New per round** of them, the position with the most
   games in the database first, whichever chapter it is in: a move in one
   chapter may be followed by one in another. A move is never taught before
   a new move of yours on the way to it. New moves are learnt a **stretch**
   at a time — your moves on to the next position where the opponent has
   more than one reply (at most 6 of yours), taken whole by the round. It
   opens in **Learn** (Review, so named while learning) (the status says "Learning new moves", with how many
   of the round's are learnt): you step through it (▶) with the chapter's
   comments and the book's arrows; on the opponent's turn the **Moves** tab
   marks their replies by the database *left out* (in the book, not in your
   lines) or *not in book* (a gap to fill). Then **Test** — 2 seconds after the stretch's
   end it takes the place of ▶ — replays the line from its first move (the
   way to the stretch played by itself) and asks your moves in it; a move missed comes back until you answer it right.
   (A chapter's own **Drill** teaches its new moves the same way.) In any
   line, **Learn this stretch again** walks you through the stretch you are
   in and tests it — for a line gone hazy.

Then: "Round 1 done — 45 reviewed · 15 new. Enough for today — or another
round?" **Another round** goes on with the next 45 and 15 (the day's **New
today** grows to make room); **Done** stops. With **New per round** set to *no
limit* a round takes every move due, then every new one. With **Auto** on
the study goes on from one chapter to the next by itself; off, **Next ›**.
After the moves due the round stops, Auto or not — "Done reviewing moves",
with the round's figures — to look back over the lines before **On to the
new moves ›**.

**‹ Previous** goes back through the round's lines, into the chapters before
too; a line gone back to asks all your moves in it (a right answer before a
move is due keeps its schedule), or steps through it in Review. **Next ›**
goes forward again — it is there only after going back, at a line's end or a
chapter's: a line being tested is not skipped. While a line is tested, where
the round stands is under the board ("Move 12 of 45", the round's right and
missed); the tabs come back in Review. On the phone, **Study** is in an open
book, beside its name.

**Study all**, at the top of the phone's book list, studies every book the
list shows (its colour, ★ Favourites only) at once, in the same rounds: up to
10 difficult moves, the longest waiting first, then 45 moves due, the most
overdue first, then 15 new ones, the position with the most games first —
from whichever book they are in, each move once (in the first book that has
it). The board turns for each chapter's colour, and the header says whose
chapter it is. Its rounds are kept apart from each book's own, and the
**Log** has it as "All books shown".

**Due chart**, beside its **Study**, shows the moves due ahead for those
books, each move once: how many now, and as a bar an hour over the next
48 hours (or a bar a day over the next 30 days) how many are due by then if
nothing is studied meantime — the part come due in that hour or day on top.
Tap a bar for its figures ("By 13:00 (in 3 h): 230 due · +40 that hour");
below, the moves coming due in 3 and 12 hours, 24 hours, 7 and 30 days.
Difficult moves wait in the backlog apart; new moves are not counted.

The day's rounds are kept on the device: opening **Study** again the same day
goes on with the next round, and a round left part-way is taken up where it
was. On the phone, **Log** shows what you studied — the last 30 days as a
bar a day, this week's figures, and each day by book and chapter. A phone
linked to the server sends its log on each sync, and the server keeps it for
good: a phone whose storage was cleared gets the last 30 days back at the
next sync.

Everything is on each chapter's lines as **Lines** and **Cut rare ends** set
them (as its drill has them). A move you learnt on a line your settings now
leave out keeps its schedule but is not asked; the study says how many there
are ("3 moves due outside your lines … are not asked"), on the desktop also
in the Study button's tip — raise **Lines**, or untick **Cut rare ends**, to
have them again. The header says where you are ("Study · round 1 · review 2
of 4"). Each chapter in the list shows its moves due today beside its name.

**Drill** on a chapter works as before — before a game, say — on the same
schedule: what it asks counts for the study, and its new moves for the day's.

### Where your books disagree

Two books (or two chapters) may give you different moves in the same
position — authors differ. **≠ 3** on a book's row says in how many
positions this book's moves of yours differ from another active book's or
chapter's; it lists them — "White · after 1.c4 e5 2.Nc3 Nf6: 3.Nf3 —
Classical English · 14 Reverse Maroczy; 3.g3 — Other · 2 …" — each chapter a
link to its board at that position. In a game you can play one: switch the
other off in its chapter, and the line below it goes too (the positions after
it never arise). Left as they are, both count as yours: the drill asks each
in its own book and says whose move it asks ("Your move — as in Classical
English"). The other book's move there counts as a miss — each book's move
is to be known in its own book — and the drill says whose it is ("3.g3 is
“Other”'s move here; this chapter plays 3.Nf3."). The **Moves** tab lists your other books' moves
at the position (once the move is answered), and so does the look step of
a Study's difficult moves.

## What comes next

Marks in the Reference tab and the opening tree for moves in the active
repertoire, and the gaps in it; your own games checked against it (where you
or the opponent left the book); the opponent's games against your lines on the
Prep page; and spaced-repetition practice — see the design.
