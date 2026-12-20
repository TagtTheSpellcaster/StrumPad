# StrumPad

[![Version](https://img.shields.io/badge/version-2.5.1-blue.svg)](https://github.com/TagtTheSpellcaster/StrumPad)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://www.gnu.org/licenses/agpl-3.0.html)
[![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E.svg)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![Web Audio API](https://img.shields.io/badge/Web%20Audio%20API-Native-8B5CF6.svg)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-CDN-06B6D4.svg)](https://tailwindcss.com/)

**▶ [Launch StrumPad](https://tagtthespellcaster.github.io/StrumPad/)**

**StrumPad v2.5.1** is a browser-based, vintage-style **chord machine and analog-modeled synthesizer** designed for playing chords, exploring harmonic progressions, and experimenting with sound.

Its main purpose is harmonic exploration: select a musical style, choose a progression, establish the key by playing its first chord, and then follow the visual guidance provided by the **Harmonic Progression Assistant**.

StrumPad combines:

- an interactive **Circle of Fifths chord matrix**
- several performance modes and voice-leading optimization
- a fully configurable, continuous **Cyclic Arpeggiator System**
- a dual-oscillator analog-style synthesis engine with integrated octave transposition
- eight instrument presets
- a **Harmonic Progression Assistant**
- a **Chord Sequencer** that plays the selected progression bar by bar

The application is built entirely with browser technologies and generates sound in real time through the **Web Audio API**. No external audio samples are required.

---

## Features

### Interactive Chord Matrix

The main instrument is a chord matrix arranged according to the **Circle of Fifths**.

The twelve chord roots are presented in this order:

**C · G · D · A · E · B · F# · Db · Ab · Eb · Bb · F**

The matrix contains seven harmonic rows:

- Major
- Minor
- Dominant 7th
- Major 7th
- Minor 7th
- Diminished
- Diminished 7th

Clicking a button selects and plays the corresponding chord.

The currently selected chord is displayed in the **Selected Chord** indicator.

---

### Performance Modes & Voice Leading

StrumPad provides performance toggles to control chord behavior and voice movement:

- **Drone Mode** — sustains the selected chord with an organ-like sound using additional harmonics.
- **Strum Mode** — plays the notes of a chord sequentially to simulate a guitar-style strum.
- **Arpeggiator** — activates a continuous, real-time configurable arpeggiator engine.
- **Smooth Voice Leading** — dynamically calculates chord inversions to minimize total movement between consecutive voices, favoring common notes and compact spans.

When none of the rhythm/arpeggio modes is active, the chord is played as a simultaneous chord.

Two independent controls set the step delay between notes: **Strum Speed** (10–80 ms) for Strum Mode and **Arp Speed** (50–400 ms) for the Arpeggiator. Both are scheduled on the Web Audio clock, so spacing is exact and not affected by timer jitter.

Only one main performance mode (Drone, Strum, or Arpeggiator) can be active at a time, while **Smooth Voice Leading** can be combined with any mode.

#### Automatic Voice Leading Reset
When playing through a harmonic progression with **Smooth Voice Leading** enabled, StrumPad automatically anchors the first chord of a new cycle back to its original fundamental voicing as soon as the **Harmonic Progression Assistant** completes the sequence and restarts from step 1. This prevents cumulative octave drift over repeated cycles.

---

### Configurable Cyclic Arpeggiator Engine

StrumPad v2.5.1 features a dedicated, continuous **Arpeggiator Engine** that transforms chord voicings into dynamic, repeating pitch patterns.

Key parameters include:

- **Patterns**:
  - **Up** — plays notes from lowest to highest pitch.
  - **Down** — plays notes from highest to lowest pitch.
  - **Up & Down** — plays ascending then descending, smoothly bouncing without repeating boundary notes.
  - **Down & Up** — plays descending then ascending without boundary repetition.
  - **Random** — selects random notes from the chord set across the configured octave span without immediate note duplication.
- **Octave Extension (1 to 4 Octaves)** — extends the base chord voicing across 1, 2, 3, or 4 octaves.
- **Rate / Metric Accents (4/4, 3/4, 6/8)** — establishes a rhythmic pulse by applying perceptual gain accents to metric downbeats (e.g., strong accents on beat 1 in 4/4 and 3/4, or primary/secondary accents on beats 1 and 4 in 6/8) without affecting note speed.
- **Real-Time Responsiveness** — changing chords, patterns, octaves, speed, or metric rates updates the sequence seamlessly on the next step without interrupting the cycle or causing audio glitches.
- **Voice Leading Integration** — respects active **Smooth Voice Leading** inversions directly as the harmonic base for the arpeggio sequence.

---

### Dual-Oscillator Analog Synthesis Engine

StrumPad uses the **Web Audio API** for real-time sound generation through a dual-oscillator architecture.

The synthesis engine provides:

- **Oscillator 1 (Main Waveform)** — selectable Sawtooth, Square, Triangle, and Sine waveforms.
- **Oscillator 2 ("Andrea's Osc2")** — an independent secondary oscillator featuring:
  - Independent waveform selection (Sawtooth, Square, Triangle, Sine).
  - Fine-grained pitch **Detune** adjustable in cents (range: -50 to +50 cents).
  - Dedicated **Osc2 Mix** control to adjust the balance between the primary and secondary oscillators.
- Low-pass and High-pass filters
- Adjustable Cutoff frequency
- Adjustable Resonance
- **Octave Transposition Slider** (-2, -1, 0, +1, +2 octaves)
- ADSR envelope
- LFO Rate and Depth
- Vibrato
- Tremolo
- Master Volume

The master volume uses a non-linear perceptual response rather than a simple linear amplitude scale.

---

### ADSR Envelope Generator (One-Shot)

Notes in StrumPad are **one-shot**: pressing a chord triggers each note once, and there is no note-off. The envelope therefore works as follows:

- **Attack** — time to reach the peak level.
- **Decay** — time to fall from the peak to the sustain level.
- **Sustain** — a *level* (0–100%), held for a fixed **0.2 s**.
- **Release** — time to fade to silence after the hold.

The lowpass filter cutoff follows the same attack/decay shape. With the highpass filter the cutoff is constant.

The vintage CRT-style monitor draws exactly this shape: the horizontal axis is real time, the dashed line marks where the release starts, and the total note duration is shown in the corner. Changing the ADSR controls updates the display and the sound engine in real time.

Consequence for presets: a preset with Sustain at 100% (such as ORGAN) does not hold a note indefinitely; it plays for the attack and decay time plus 0.2 s, then releases. Sustained sounds are provided by **Drone Mode**.

**Drone Mode** uses its own voice: it ignores waveform, Osc2, decay, sustain, release and LFO, and uses only the Attack time. A drone chord is held until the next chord, the mode is turned off or audio is switched off; replaced chords fade out in about 30 ms.

**Tremolo** is a true amplitude modulation applied after the envelope: the level swings between (1 − Depth) and 1, so release tails remain silent.

---

### Master Bus & Voice Management

- The master output passes through a dynamics compressor with limiter-like settings, to keep dense chords and fast arpeggios from clipping.
- The mix of Osc1 and Osc2 is normalised, so changing **Osc2 Mix** changes the balance and not the overall level.
- Polyphony is capped at **48 simultaneous voices**; when the cap is exceeded the oldest voice fades out quickly.
- The master volume is applied even while audio is switched off.

---

### Synth Presets

StrumPad includes eight predefined instrument-style presets:

- **PIANO**
- **GUITAR**
- **BASS**
- **ORGAN**
- **STRINGS**
- **BRASS**
- **PAD**
- **LEAD**

Selecting a preset automatically updates the synthesis parameters, envelope, filter settings, octave offset and the **second oscillator** (waveform, detune and mix) to match the selected instrument configuration. The Osc 2 values are part of each preset, so the presets no longer share the same second oscillator:

| Preset | Osc 1 | Osc 2 | Detune | Osc 2 mix |
|---|---|---|---|---|
| PIANO | triangle | square | +2 cents | 25% |
| GUITAR | sawtooth | square | +4 cents | 30% |
| BASS | sawtooth | square | 0 | 50% |
| ORGAN | square | sine | 0 | 60% |
| STRINGS | sawtooth | sawtooth | +14 cents | 100% |
| BRASS | sawtooth | sawtooth | +6 cents | 70% |
| PAD | triangle | triangle | -10 cents | 100% |
| LEAD | sawtooth | square | +7 cents | 50% |

The values are defined in `SYNTH_PRESETS` (`osc2Waveform`, `osc2Detune`, `osc2Mix`) and can be edited there. After loading a preset the Osc 2 controls can still be changed by hand.

---

# Harmonic Progression Assistant

The **Harmonic Progression Assistant** is the central feature of StrumPad.

It is designed to turn the chord matrix into an interactive harmonic guide rather than simply a collection of independent chords.

The assistant contains predefined harmonic progressions organized by musical genre and style.

Available categories include:

- Classical & Traditional
- Jazz & Dixieland
- Pop & Rock
- Country & Folk
- Blues
- Funk & Disco
- Heavy Metal & Hard Rock
- Gospel & Soul
- Latin & Salsa
- Other Styles

Each style contains a progression expressed using **Roman numeral notation**.

For example:

```text
Golden Pop
I - V (bVII) - vi (I) - IV (ii)
```

Chords outside the parentheses are the **main** chords of each step. Chords inside the parentheses are **alternatives** (substitutions) that can be played in place of the main chord.

Using the assistant:

1. Select a **Musical Genre** and a **Style**. The progression is shown in Roman numerals.
2. Press the first chord of the progression on the matrix. StrumPad deduces the key from that chord and shows the progression in real chord names, for example `Chords [C]: C - G(F) - Am(C) - F(Dm)`.
3. The buttons for the next step are highlighted: **solid amber** for the main chord and **dashed blue** for the alternatives.
4. Pressing the expected chord advances to the next step. After the last step the progression restarts from step 1.
5. A chord that is not part of the next step does not advance or reset the progression. Pressing a chord that is a valid first step restarts the progression in the key deduced from that chord.

**Smooth Voice Leading** becomes available once a genre and a style are selected, and applies only to chords that belong to the progression.

Notation notes: lowercase numerals are minor chords, `b` lowers a degree by a semitone, `°` is diminished, and a plain lowercase `vii` is read as the diminished leading-tone chord. Chord names use flats (Db, Eb, Ab, Bb) and F#, the same spelling as the matrix.

---

# Chord Sequencer

The **Chord Sequencer** plays the progression selected in the Progression Assistant and loops until stopped.

Each chord of the style lasts **one bar**. A bar is a block of 4 square cells, one per beat (3 cells for 3/4 styles), and every cell of the bar shows the chord, so the chord is heard on every beat. The cells look like the matrix buttons (same size, same colour for each chord quality, same LED). Example, Circle Progression: `I I I I | vi vi vi vi | ii ii ii ii | V V V V`. The 12-bar blues is 12 bars (48 cells): `I I I I | I I I I | I I I I | I I I I | IV IV IV IV | IV IV IV IV | I I I I | I I I I | V V V V | IV IV IV IV | I I I I | V V V V` (the exact chords of each bar are those of the style).

How to use it:

1. Select a **Musical Genre** and a **Style**. The sequencer shows the cells of the progression with the Roman numerals of the style.
2. Press the first chord of the progression on the matrix (for example `C`). The key is deduced, and the cells show the real chord names.
3. Press **Play**, next to the cells. The sequence starts from the first chord and loops. The cell of the current beat is lit like a pressed matrix button, and its bar is highlighted. **Stop** ends playback.
4. Turn the **Tempo** knob to change the speed between 50% and 150% of the typical tempo of the style, also while playing. Drag up/down, use the mouse wheel or the arrow keys (Page Up/Down for larger steps, Home/End for the limits). Double-click resets it to 100%.

Notes:

- The tempo is in beats per minute; a chord lasts one bar (4 beats, or 3 in 3/4). The typical tempo and meter of each style (for example 3/4 for the Country Waltz) are estimates and can be edited in `GENRE_DEFAULTS` and `STYLE_OVERRIDES` at the top of `sequencer.js`.
- The sequence restarts from the first bar right after the last one.
- The sequencer plays through the matrix: chords follow the active performance mode (plain, Strum, Arpeggiator or Drone), **Smooth Voice Leading** and the progression highlights.
- The tempo is integrated on the Web Audio clock, so tempo changes are continuous. Beats are fired by a 10 ms scheduler: in tests the interval between beats deviated by at most about 16 ms from the exact value.
- Play needs the audio switched on, and stops if audio is switched off or if the genre or style is changed.
- Chords pressed by hand during playback are played on top of the sequence and may leave the progression highlights out of step until the next bar.

## Drums and Bass

Under **Play** there are three switches, **Chords**, **Drums** and **Bass**. All are on by default and can be switched on and off at any moment, also while the sequence is playing. With Chords off only drums and bass are heard; the progression keeps advancing (the matrix highlights and the "Selected Chord" label follow it), and chord voices that are sounding, such as a drone, are released. With Drums and Bass off the sequencer plays only the chords.

- **Sound:** everything is synthesised with the Web Audio API (no samples). The kit has kick, snare, side stick, clap, closed/open/pedal hi-hat, ride, three toms, shaker, cowbell, clave and conga. The bass has five timbres (upright, finger, pick, synth, sub), chosen by style.
- **Patterns:** each of the 62 styles is mapped to one of 24 rhythmic "feels" (rock, pop, hard rock, shuffle, slow blues, swing, Dixieland, country, waltz, ballad, bluegrass train, funk, disco, metal, gallop, doom, gospel, soul ballad, neo-soul, salsa, bossa, samba, reggae, soft). The feels live in `rhythm.js` (`FEELS` and `STYLE_FEEL`) and are written on a 16th-note grid, so they can be edited as text. Swing (triplet feel) is applied to the off-beat 8th where the style requires it.
- **Variation:** every pattern has one variation, a fill (snare or tom roll) in the last bar of the progression. It is not played in the other bars. Progressions with a single bar have no fill.
- **Bass line:** it is built bar by bar from the chord of the bar, so it follows the progression. The notes are chord tones (root, third, fifth, sixth, seventh, octave). Where a pattern ends a bar with an approach note and the next chord has a different root, that note is the half step below the next root; if the next root is the same, a chord tone is used. In the salsa feel the bass anticipates the next chord (tumbao). The last bar looks at the first one, so the loop is continuous.
- **Chord modes:** in plain and Strum mode the chord is struck on every beat. Drone is a continuous mode and is started once per bar.
- **Arpeggiator:** the arpeggio is never swung: the swing of a feel (shuffle, swing, gospel, reggae, neo-soul and so on) is applied to drums and bass only, while chords and arpeggio stay on the straight grid. While the sequencer plays, the arpeggiator is driven by the sequencer and locked to its tempo: 4 notes per beat, so 16 notes per 4/4 bar (12 in 3/4). The **Arp Speed** slider is disabled and shows "synced"; it is enabled again, with its previous value, when the sequencer stops. The arpeggio follows the chord of each bar and restarts from its first note at every bar, so with patterns whose note list does not divide 16 (for example Up/Down) the last cycle of the bar is cut. Pattern, Octaves and Rate (accents) keep working. An arpeggio started by hand before Play is stopped when Play is pressed.
- **Levels:** drums and bass follow the master volume but bypass the chord compressor; chords, drums and bass end in a common limiter and a soft clipper, so the sum cannot exceed full scale. The balance is set by `DRUM_LEVEL` and `BASS_LEVEL` in `sequencer.js`.
- **Timing:** drums, bass and chords are scheduled 50 ms ahead on the Web Audio clock. In tests all drum hits fell on the 16th grid with a deviation below 0.001 ms and chord and drums started at the same time.
