# The Analysis page

The **Analysis** page (top bar, next to My games) follows your own games through
an analysis: first on your own, then with a trainer in an online training.
Each game is a card in one of five columns:

| Column | What it holds |
|---|---|
| **To analyse** | Games you picked for an analysis. |
| **Analysed myself** | Games you have analysed, ready to submit for a training. |
| **Scheduled** | Games submitted for a training. Each has the training's date and the trainer, and the cards are grouped by training ("12 Jan · IM …"). |
| **Add comments** | Games whose training's day has come. They wait here until the training's comments are in the game. |
| **Done** | Finished games from the last 30 days. Tick **All done games** to see every one. |

## Putting games on the board

In **My games** (or any game list), select a game, or several with Ctrl-click,
and choose **Add to analysis** in the preview's **More** menu. A game's
**Details** also has **+ Add to analysis**. Nothing is put on the board
automatically.

## Moving a card

- **Drag** a card to another column, or use its button: **Analysed →**,
  **Schedule →**, **Comments added ✓**.
- **Scheduling** asks for the training's date and the trainer. The trainers
  you used before are offered as you type. Trainings already planned are
  offered as one-tap choices, so the next game goes to the same meeting.
- A card moves from Scheduled to **Add comments** by itself on the training's
  day.
- A card's **⋯** menu offers more:
  - change the training's date or trainer;
  - schedule a game without analysing it first;
  - mark it done;
  - move it back a column (going back clears that step's date);
  - take it off the board (the game itself stays).
- A click on a card opens the game in **Boards** (the page of opened games, called Analysis before).

When you save your moves or comments in a game that is in **To analyse**, LPDO
asks once whether to mark it **Analysed myself**. When the game is in
**Add comments**, it asks once whether the training's comments are all in, which
sends the game to **Done**.

## In the game lists and Details

- **Marks:** a game on the board shows its column in the game list, in front
  of the event. A finished game shows **Analysed**.
- **Filter:** the list's **Analysis** filter shows only the games on the board,
  the analysed ones, or every game that has ever been on it.
- **Details:** a game's Details lists its steps, for example "added 2 Dec ·
  analysed myself 5 Dec · training 12 Jan with IM … · done 13 Jan". The
  steps are kept after the game drops off Done.

## Backups

A collection's backup writes each game's study as extra PGN tags:
`LpdoStudyAdded`, `LpdoStudyAnalysed`, `LpdoTraining`, `LpdoTrainer` and
`LpdoStudyDone`. Importing the backup into a database without those games
puts them back on the board, and the tags are taken out of the stored PGN
again. If a duplicate game is merged away, its place on the board passes to
the game that is kept.
