# Block Buddies Build Spec
## Sound Blocks: Short Vowels

(Spec from Ryan, 2026-09-27, kept verbatim. Shipped as v1.32.0 — see
CHANGELOG.md and BACKLOG.md item 24 for what was actually built.)

### Goal

Add the next reading-focused educational game to the existing **Puzzle Blocks** framework.

The new mode should teach early phonics by having the player hear and see simple CVC words, then choose the correct **middle vowel**.

Example:

- Picture: cat
- Display: `C _ T`
- Choices: `A`, `I`, `O`
- Game speaks: "cat"
- Player bumps the correct letter block
- Correct answer completes `CAT`
- Game speaks "cat" again
- Reward with candy and existing positive feedback

This should feel like Block Buddies first and educational software second.

---

# 1. New Puzzle Blocks Mode

Add:

**Sound Blocks: Short Vowels**

Reuse the existing Puzzle Blocks engine rather than creating a separate minigame architecture.

Primary mechanic:

1. Show an image representing a simple word.
2. Display the word with its middle vowel missing.
3. Present approximately three physical answer blocks.
4. Speak the complete word automatically when the puzzle begins.
5. Allow the player to replay the pronunciation.
6. Player bumps a letter block.
7. Correct answer:
   - letter moves into place
   - complete word is displayed
   - word is spoken again
   - candy/reward animation
   - advance normally
8. Incorrect answer:
   - use existing playful Puzzle Blocks feedback
   - no score penalty
   - allow another attempt

Keep the room forgiving and replayable.

---

# 2. Text-to-Speech Layer

Add a small reusable speech abstraction using the browser Web Speech API / `speechSynthesis`.

Conceptually something like:

```js
Speech.say("cat")
Speech.cancel()
Speech.available
```

Do not tightly couple browser speech synthesis to Puzzle Blocks. Treat speech as a reusable game-level service because we will likely use it throughout future literacy games.

Recommended defaults:

- English: `en-US`
- slightly slower than normal adult speech, approximately `0.8–0.9`
- select a natural system voice where available
- gracefully fall back to the browser/device default
- cancel previous speech before starting new speech
- respect the game's mute/audio settings
- fail gracefully if speech synthesis is unavailable

If practical, temporarily reduce music volume while speech is playing, then restore it when speech completes.

Do not introduce a server dependency or external speech API for this version.

---

# 3. Replay Control

Provide an obvious way for the player to hear the word again.

Ideally use a physical **speaker/sound block** or another interaction consistent with Block Buddies rather than a conventional UI button.

Bumping it should simply repeat the current target word.

The player should be able to replay pronunciation as many times as desired.

---

# 4. Initial Curriculum

Start small.

Create approximately **20 simple CVC words**, roughly four examples for each short vowel.

Possible starting set:

### Short A
- cat
- bat
- hat
- fan

### Short E
- bed
- red
- hen
- net

### Short I
- pig
- sit
- fin
- pin

### Short O
- dog
- log
- hot
- top

### Short U
- bug
- sun
- cup
- run

Adjust individual words where necessary to reuse strong existing Block Buddies artwork.

Avoid words that introduce unnecessary phonics complexity in this first mode.

In particular, avoid:

- silent E
- vowel teams
- digraph-heavy words
- irregular spellings
- ambiguous pictures
- words whose pronunciation does not clearly demonstrate the target short vowel

---

# 5. Educational Word Metadata

Do not simply treat these as another arbitrary word array.

Begin a reusable phonics-oriented data structure so future educational modes can build on the same content.

Conceptually:

```js
{
    word: "cat",
    image: "cat",
    pattern: "CVC",
    vowel: "a",
    difficulty: 1,
    speech: "cat"
}
```

The exact implementation is up to you.

The important architectural principle is that vocabulary can eventually carry metadata such as:

- word
- image
- phonics pattern
- target vowel
- beginning sound
- ending sound
- word family
- difficulty
- speech text
- future phoneme/audio information

Do not over-engineer the schema yet. Establish enough structure that hundreds of words could eventually be organized without rewriting the system.

---

# 6. Important TTS Limitation

For this release, use browser TTS for **whole words only**.

Example:

`cat`

Do **not** depend on browser TTS to accurately teach isolated phonemes such as:

`/k/ /æ/ /t/`

Precise phoneme instruction may eventually use curated prerecorded audio.

Design the speech abstraction so prerecorded audio could later coexist with synthesized speech.

---

# 7. Integrate Speech Into Existing Literacy Modes

Once the reusable Speech service exists, add pronunciation replay to the existing literacy Puzzle Blocks modes where practical:

- Beginning Letters
- Ending Letters
- new Short Vowels mode

When a word puzzle starts, speaking the complete word should be available automatically or through the same speaker interaction.

Do not substantially redesign the existing modes.

---

# 8. UX Philosophy

Preserve existing Puzzle Blocks principles:

- no grades
- no lives
- no harsh failure state
- immediate feedback
- experimentation is safe
- physical game-world interactions instead of menus where practical
- candy and celebration for success
- simple enough for a young child to understand without instructions

The target educational skill may require reading or listening, but navigating the game should not.

This creates a useful exception to the historical "no reading required" principle:

> Educational rooms may require the skill being taught, but should remain optional, playful, forgiving, and self-explanatory.

---

# 9. Future Direction

Do not implement these now, but structure this work so Sound Blocks can eventually grow into a broader reading system:

1. Short vowels
2. Beginning sounds
3. Word families
4. Rhyming
5. Blending
6. Digraphs
7. Consonant blends
8. Build the entire word
9. Sight/high-frequency words where appropriate
10. Very short decodable sentences

The next release is intentionally just **Short Vowels + reusable speech infrastructure**.

---

# Definition of Done

The feature is complete when:

- Sound Blocks appears as a functioning Puzzle Blocks mode.
- At least ~20 CVC words are available.
- Each puzzle includes an appropriate image.
- The complete word is spoken when appropriate.
- The player can replay pronunciation.
- Correctly choosing the middle vowel completes the word.
- Existing candy/reward mechanics work.
- Incorrect choices remain playful and non-punitive.
- Speech respects game audio settings and fails safely on unsupported devices.
- Beginning/Ending Letter modes can reuse the new speech layer.
- No external service or API is required.
- Documentation/backlog/version history are updated appropriately.

Prioritize a clean reusable implementation over adding a large vocabulary. This is the first step toward a larger reading system, not the entire curriculum.
