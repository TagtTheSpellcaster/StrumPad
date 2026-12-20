/**
 * StrumPad Rhythm Section
 *
 * Drums and bass for the Chord Sequencer. Everything is synthesised with the
 * Web Audio API (no samples). The module is independent from app.js: it only
 * needs an AudioContext and a destination node.
 *
 * Patterns are written on a 16th-note grid (4 steps per beat, so 16 steps per
 * bar in 4/4 and 12 in 3/4). Every style of GENRES_DATA is mapped to a "feel"
 * (STYLE_FEEL). A feel holds:
 *   - drums: one string per drum voice, one character per step
 *   - fill:  rows that replace the main rows in the LAST bar of the progression
 *            (this is the only variation of the pattern)
 *   - bass:  one or more bar patterns (they alternate bar by bar)
 *   - swing: delay of the off-beat 8th, in beats (1/6 = triplet swing)
 *
 * Drum characters: X = accent, x = normal, g = ghost note, . = rest.
 *
 * Bass characters (the bass follows the chord of each bar):
 *   r root        3 third        5 fifth        6 sixth (major)     7 seventh
 *   8 octave      a approach note to the NEXT chord's root (half step below);
 *                 if the next chord has the same root: the fifth
 *   A same as 'a', but the root when the next root is the same
 *   n root of the NEXT chord (anticipation, as in the salsa tumbao)
 *   _ holds the previous note     . rest
 */
(function () {
    'use strict';

    const STEPS_PER_BEAT = 4;
    const LEVEL = { X: 1.0, x: 0.7, g: 0.32 };

    // ------------------------------------------------------------------
    // Feels
    // ------------------------------------------------------------------
    const FEELS = {
        // Soft background: classical styles, ambient, dream pop
        soft: {
            vel: 0.55, swing: 0,
            drums: { k: 'X.......x.......', r: '....x.......x...', h: 'x...x...x...x...' },
            fill:  { r: '....x.......xxxX', k: 'X.......x.....x.' },
            bass: ['r_______5_______'], bassTone: 'finger', bassGate: 1.0
        },
        // Jazz: ride pattern, hi-hat on 2 and 4, feathered kick
        swing: {
            vel: 0.7, swing: 1 / 6,
            drums: { d: 'X...x.x.X...x.x.', p: '....x.......x...', k: 'g...g...g...g...', s: '......g.....g...' },
            fill:  { s: '......g.....xgxX', t2: '..............x.' },
            bass: ['r...3...5...a...', 'r...5...3...a...'], bassTone: 'upright', bassGate: 0.9
        },
        // Dixieland: two-beat feel
        dixie: {
            vel: 0.75, swing: 1 / 6,
            drums: { k: 'X.......x.......', r: '....x.......x...', d: 'x...x.x.x...x.x.' },
            fill:  { s: '........x.x.xxxX', r: '................' },
            bass: ['r_______5_____a_'], bassTone: 'upright', bassGate: 0.8
        },
        // Straight rock
        rock: {
            vel: 0.85, swing: 0,
            drums: { k: 'X.......X.x.....', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { s: '....X.......xxxX', h: 'x.x.x.x.x.x.....', t1: '............x...' },
            bass: ['r.r.r.r.r.r.r.A.'], bassTone: 'pick', bassGate: 0.85
        },
        // Pop: lighter, syncopated kick
        pop: {
            vel: 0.8, swing: 0,
            drums: { k: 'X.....x.X.......', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.', o: '..............x.' },
            fill:  { s: '....X...X.x.xxXX', h: 'x.x.x.x.x.x.....', o: '................' },
            bass: ['r_.r..r.r_.r..A.'], bassTone: 'finger', bassGate: 0.9
        },
        // Hard rock / anthem: bigger kick, open hat on 4&
        hardrock: {
            vel: 0.9, swing: 0,
            drums: { k: 'X.....x.X.x...x.', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.', o: '..............x.' },
            fill:  { s: '....X.......xxxX', t2: '..........x.....', t3: '...........x....', h: 'x.x.x.x.x.......', o: '................' },
            bass: ['r.r.r.r.r.r.r.A.'], bassTone: 'pick', bassGate: 0.8
        },
        // Blues / 50s shuffle (triplet feel)
        shuffle: {
            vel: 0.8, swing: 1 / 6,
            drums: { k: 'X.......X.......', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { s: '....X.......xxXx', h: 'x.x.x.x.x.x.....' },
            bass: ['r.3.5.6.7.6.5.a.'], bassTone: 'finger', bassGate: 0.9
        },
        // Slow blues: ride in triplet feel, soft kick
        slowblues: {
            vel: 0.7, swing: 1 / 6,
            drums: { k: 'X.......x.......', s: '....X.......X...', d: 'x.x.x.x.x.x.x.x.' },
            fill:  { s: '....X.......xxxX', d: 'x.x.x.x.x.x.....' },
            bass: ['r.3.5.6.7.6.5.a.'], bassTone: 'finger', bassGate: 0.95
        },
        // Country: kick/rim backbeat, light hat
        country: {
            vel: 0.75, swing: 0,
            drums: { k: 'X.......X.......', r: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { r: '....X.......xxxX', h: 'x.x.x.x.x.x.....' },
            bass: ['r...5...r...a...'], bassTone: 'upright', bassGate: 0.85
        },
        // Waltz (3/4, 12 steps)
        waltz: {
            vel: 0.7, swing: 0,
            drums: { k: 'X...........', r: '....x...x...', h: 'x.x.x.x.x.x.' },
            fill:  { r: '....x...xxxX', h: 'x.x.x.x.....' },
            bass: ['r...5...a...'], bassTone: 'upright', bassGate: 0.85
        },
        // Ballad
        ballad: {
            vel: 0.65, swing: 0,
            drums: { k: 'X.......x.x.....', s: '....x.......x...', h: 'x...x...x...x...' },
            fill:  { s: '....x.......xxxX', k: 'X.......x.......' },
            bass: ['r_______5_____a_'], bassTone: 'finger', bassGate: 1.0
        },
        // Bluegrass / fast two-beat with snare train
        train: {
            vel: 0.7, swing: 0,
            drums: { k: 'X.......X.......', s: 'x.g.X.g.x.g.X.g.' },
            fill:  { s: 'x.g.X.g.x.g.xxxX' },
            bass: ['r...5...r...a...'], bassTone: 'upright', bassGate: 0.8
        },
        // Funk: 16th hi-hat, syncopated kick, ghost snares
        funk: {
            vel: 0.85, swing: 0,
            drums: { k: 'X..x.....xx.....', s: '....X..g.g..X..g', h: 'XgxgXgxgXgxgXgxg' },
            fill:  { s: '....X..g.g..xxXX', h: 'XgxgXgxgXgxg....' },
            bass: ['r..8.r.r..r.7.A.'], bassTone: 'synth', bassGate: 0.75
        },
        // Disco: four on the floor, open hat on the off-beats
        disco: {
            vel: 0.85, swing: 0,
            drums: { k: 'X...X...X...X...', c: '....X.......X...', h: 'x...x...x...x...', o: '..x...x...x...x.' },
            fill:  { s: '............xxXX', c: '................', o: '..x...x.........' },
            bass: ['r.8.r.8.r.8.r.A.'], bassTone: 'synth', bassGate: 0.7
        },
        // Metal: 8th-note kick, ride
        metal: {
            vel: 0.9, swing: 0,
            drums: { k: 'X.X.X.X.X.X.X.X.', s: '....X.......X...', d: 'x.x.x.x.x.x.x.x.' },
            fill:  { k: 'X.X.X.X.X.X.....', s: '....X...........', t1: '............X...', t2: '.............X..', t3: '..............X.' },
            bass: ['r.r.r.r.r.r.r.A.'], bassTone: 'pick', bassGate: 0.6
        },
        // Gallop (8th + two 16ths)
        gallop: {
            vel: 0.9, swing: 0,
            drums: { k: 'X.xxX.xxX.xxX.xx', s: '....X.......X...', d: 'x...x...x...x...' },
            fill:  { k: 'X.xxX.xxX.xx....', t1: '............X...', t2: '.............X..', t3: '..............X.' },
            bass: ['r_rrr_rrr_rrr_rA'], bassTone: 'pick', bassGate: 0.6
        },
        // Doom / cinematic: half-time
        doom: {
            vel: 0.85, swing: 0,
            drums: { k: 'X.......x.......', s: '........X.......', d: 'x...x...x...x...' },
            fill:  { t3: '............XXXX', s: '........X.......' },
            bass: ['r_____________a_'], bassTone: 'sub', bassGate: 1.0
        },
        // Gospel: shuffle with hand claps
        gospel: {
            vel: 0.75, swing: 1 / 6,
            drums: { k: 'X.......x.......', c: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { c: '....X.......xxxX', h: 'x.x.x.x.x.x.....' },
            bass: ['r_..5.r.r_..5.a.'], bassTone: 'finger', bassGate: 0.9
        },
        // Soul ballad: slow, rim backbeat
        soulballad: {
            vel: 0.6, swing: 1 / 6,
            drums: { k: 'X.....x.........', r: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { r: '....X.......xxxX', h: 'x.x.x.x.x.x.....' },
            bass: ['r_______5___r_a_'], bassTone: 'finger', bassGate: 1.0
        },
        // Neo-soul: laid-back, ghost snares, slight swing
        neosoul: {
            vel: 0.7, swing: 0.07,
            drums: { k: 'X.....x...x.....', s: '....X.....g.X..g', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { s: '....X.....g.xxXx', h: 'x.x.x.x.x.x.....' },
            bass: ['r_.r..5.r.r..7a.'], bassTone: 'finger', bassGate: 0.85
        },
        // Salsa: son clave 3-2, cowbell, conga tumbao, bass anticipates the next chord
        salsa: {
            vel: 0.7, swing: 0,
            drums: { cl: 'X..x..x...x.x...', cb: 'X...x...X...x...', cg: '..g.x.g...g.x.gx', k: 'x.......x.......', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { cg: '..g.x.g...g.xxxX', cb: 'X...x...X.......' },
            bass: ['......r.....5.n.'], bassTone: 'finger', bassGate: 0.8
        },
        // Bossa nova: cross-stick clave, soft kick
        bossa: {
            vel: 0.6, swing: 0,
            drums: { r: 'X..x..x...x..x..', k: 'X.....x.X.....x.', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { r: 'X..x..x...x.xxxX', k: 'X.....x.X.......' },
            bass: ['r_____5_r_____a_'], bassTone: 'finger', bassGate: 0.95
        },
        // Samba: shaker 16ths, surdo on 2 and 4
        samba: {
            vel: 0.65, swing: 0,
            drums: { w: 'XgxgXgxgXgxgXgxg', t3: '....X.......X...', k: 'x.......x.......' },
            fill:  { t3: '....X.......xxxX', w: 'XgxgXgxgXgxg....' },
            bass: ['r...5.r.r...5.a.'], bassTone: 'finger', bassGate: 0.85
        },
        // Reggae: one drop
        reggae: {
            vel: 0.7, swing: 0.1,
            drums: { k: '........X.......', r: '........X.......', h: 'x.x.x.x.x.x.x.x.' },
            fill:  { r: '........X...xxxX', h: 'x.x.x.x.x.x.....' },
            bass: ['r_..5...r_..5.a.'], bassTone: 'sub', bassGate: 0.9
        }
    };

    // Style -> feel (every style of GENRES_DATA)
    const STYLE_FEEL = {
        'Classical & Traditional/Circle Progression': 'soft',
        'Classical & Traditional/Simple Cadence': 'soft',
        'Classical & Traditional/Pachelbel': 'soft',
        'Classical & Traditional/Diminished Cadence': 'soft',
        'Classical & Traditional/Romanesca': 'soft',
        'Classical & Traditional/Andalusian Classical': 'soft',

        'Jazz & Dixieland/Classic Jazz Cadence': 'swing',
        'Jazz & Dixieland/Minor Jazz Cadence': 'swing',
        'Jazz & Dixieland/Jazz Turnaround': 'swing',
        'Jazz & Dixieland/Dixieland Loop': 'dixie',
        'Jazz & Dixieland/Rhythm Changes': 'swing',
        'Jazz & Dixieland/Backdoor Progression': 'swing',
        'Jazz & Dixieland/Tritone Substitution': 'swing',
        'Jazz & Dixieland/Diminished Passing Chord': 'swing',

        'Pop & Rock/Golden Pop': 'pop',
        'Pop & Rock/Golden Fifties': 'shuffle',
        'Pop & Rock/Mixolydian Rock': 'rock',
        'Pop & Rock/Andalusian Cadence': 'rock',
        'Pop & Rock/Rock Anthem': 'hardrock',
        'Pop & Rock/Descending Pop': 'pop',

        'Country & Folk/Country Three-Chord': 'country',
        'Country & Folk/Twelve-Bar Country': 'country',
        'Country & Folk/Country Waltz': 'waltz',
        'Country & Folk/Country Ballad': 'ballad',
        'Country & Folk/Bluegrass Breakdown': 'train',
        'Country & Folk/Folk Ballad': 'ballad',

        'Blues/12-Bar Blues': 'shuffle',
        'Blues/Quick Change Blues': 'shuffle',
        'Blues/8-Bar Blues': 'shuffle',
        'Blues/16-Bar Blues': 'shuffle',
        'Blues/Minor Blues': 'slowblues',
        'Blues/Jazz Blues': 'swing',

        'Funk & Disco/Classic Funk': 'funk',
        'Funk & Disco/Disco Vamp': 'disco',
        'Funk & Disco/Funk Turnaround': 'funk',
        'Funk & Disco/Funk Minor Groove': 'funk',
        'Funk & Disco/Disco Four-Chord': 'disco',
        'Funk & Disco/Funk Dominant Groove': 'funk',

        'Heavy Metal & Hard Rock/Power Metal': 'metal',
        'Heavy Metal & Hard Rock/Aeolian Metal': 'metal',
        'Heavy Metal & Hard Rock/Phrygian Metal': 'metal',
        'Heavy Metal & Hard Rock/Metal Gallop': 'gallop',
        'Heavy Metal & Hard Rock/Doom Metal': 'doom',
        'Heavy Metal & Hard Rock/Heavy Rock': 'hardrock',

        'Gospel & Soul/Gospel Cascade': 'gospel',
        'Gospel & Soul/Soul Preacher': 'gospel',
        'Gospel & Soul/Church Cadence': 'gospel',
        'Gospel & Soul/Gospel Walkdown': 'gospel',
        'Gospel & Soul/Soul Ballad': 'soulballad',
        'Gospel & Soul/Gospel Turnaround': 'gospel',

        'Latin & Salsa/Classic Montuno': 'salsa',
        'Latin & Salsa/Salsa Clave': 'salsa',
        'Latin & Salsa/Latin Vamp': 'salsa',
        'Latin & Salsa/Bossa Nova': 'bossa',
        'Latin & Salsa/Samba Progression': 'samba',
        'Latin & Salsa/Minor Latin Groove': 'bossa',

        'Other Styles/Reggae Groove': 'reggae',
        'Other Styles/Neo-Soul': 'neosoul',
        'Other Styles/Dream Pop': 'soft',
        'Other Styles/Ambient Progression': 'soft',
        'Other Styles/Modal Groove': 'neosoul',
        'Other Styles/Cinematic': 'doom'
    };

    const GENRE_FALLBACK = {
        'Classical & Traditional': 'soft', 'Jazz & Dixieland': 'swing', 'Pop & Rock': 'rock',
        'Country & Folk': 'country', 'Blues': 'shuffle', 'Funk & Disco': 'funk',
        'Heavy Metal & Hard Rock': 'metal', 'Gospel & Soul': 'gospel', 'Latin & Salsa': 'bossa',
        'Other Styles': 'soft'
    };

    function feelIdFor(genre, style) {
        return STYLE_FEEL[genre + '/' + style] || GENRE_FALLBACK[genre] || 'rock';
    }

    // ------------------------------------------------------------------
    // Planning (pure functions: no audio)
    // ------------------------------------------------------------------

    // Offset (in beats) of a step from its grid position: swing on the off-beat 8th
    function stepOffset(feel, step) {
        const r = step % STEPS_PER_BEAT;
        if (r === 2) return feel.swing;
        if (r === 1 || r === 3) return feel.swing * 0.5;
        return 0;
    }

    // Drum hits of one bar, as an array indexed by step: [{ voice, vel }, ...]
    function planDrums(feelId, stepsPerBar, isFillBar) {
        const feel = FEELS[feelId];
        const rows = Object.assign({}, feel.drums, isFillBar ? feel.fill : {});
        const out = [];
        for (let s = 0; s < stepsPerBar; s++) out.push([]);
        Object.keys(rows).forEach(voice => {
            const row = rows[voice];
            for (let s = 0; s < stepsPerBar; s++) {
                const lv = LEVEL[row[s]];
                if (lv) out[s].push({ voice, vel: lv * feel.vel });
            }
        });
        return out;
    }

    // Lowest bass register: E1 (28) .. D#2 (39) for the root
    function bassRoot(pc) {
        return 28 + (((pc - 28) % 12) + 12) % 12;
    }

    // cur / next: { pc: 0..11, iv: intervals array of the chord }
    function chordTone(token, cur) {
        const r = bassRoot(cur.pc);
        const iv = cur.iv;
        switch (token) {
            case 'r': return r;
            case '3': return r + iv[1];
            case '5': {
                const f = r + iv[2];
                return f > 45 ? f - 12 : f;
            }
            case '6': return r + 9;
            case '7': return r + (iv[3] !== undefined ? iv[3] : (iv[1] === 4 ? 9 : 10));
            case '8': return r + 12;
            default: return r;
        }
    }

    function approachNote(cur, next) {
        const nr = bassRoot(next.pc);
        return nr === 28 ? nr + 1 : nr - 1;
    }

    // Bass notes of one bar, as an array indexed by step: { midi, len } or null.
    // 'len' is in steps; the gate of the feel is applied by the player.
    function planBass(feelId, barIndex, stepsPerBar, cur, next) {
        const feel = FEELS[feelId];
        const pattern = feel.bass[barIndex % feel.bass.length];
        const sameRoot = (cur.pc % 12) === (next.pc % 12);
        const out = [];
        for (let s = 0; s < stepsPerBar; s++) out.push(null);

        let last = null;
        for (let s = 0; s < stepsPerBar; s++) {
            const ch = pattern[s];
            if (ch === undefined || ch === '.' || ch === '_') continue;
            let midi;
            if (ch === 'a') midi = sameRoot ? chordTone('5', cur) : approachNote(cur, next);
            else if (ch === 'A') midi = sameRoot ? chordTone('r', cur) : approachNote(cur, next);
            else if (ch === 'n') midi = bassRoot(next.pc);
            else midi = chordTone(ch, cur);

            let len = 1;
            while (s + len < stepsPerBar && pattern[s + len] === '_') len++;
            last = { midi, len, token: ch };
            out[s] = last;
        }
        return out;
    }

    // ------------------------------------------------------------------
    // Sound
    // ------------------------------------------------------------------
    class DrumKit {
        constructor(ctx, destination) {
            this.ctx = ctx;
            this.bus = ctx.createGain();
            this.bus.gain.value = 1.0;
            this.bus.connect(destination);
            this.noise = this.makeNoise();
            this.openHat = null;   // gain node of the last open hat (closed hat chokes it)
        }

        makeNoise() {
            const len = this.ctx.sampleRate;
            const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
            const d = buf.getChannelData(0);
            for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
            return buf;
        }

        // noise burst through a filter and an exponential decay
        noiseHit(when, vel, type, freq, q, decay, peak) {
            const c = this.ctx;
            const src = c.createBufferSource();
            src.buffer = this.noise;
            const f = c.createBiquadFilter();
            f.type = type; f.frequency.value = freq; f.Q.value = q;
            const g = c.createGain();
            const a = Math.max(0.0002, vel * peak);
            g.gain.setValueAtTime(a, when);
            g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
            src.connect(f); f.connect(g); g.connect(this.bus);
            src.start(when, Math.random() * 0.5);
            src.stop(when + decay + 0.02);
            return g;
        }

        toneHit(when, vel, type, f0, f1, sweep, decay, peak) {
            const c = this.ctx;
            const o = c.createOscillator();
            o.type = type;
            o.frequency.setValueAtTime(f0, when);
            if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, when + sweep);
            const g = c.createGain();
            g.gain.setValueAtTime(Math.max(0.0002, vel * peak), when);
            g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
            o.connect(g); g.connect(this.bus);
            o.start(when);
            o.stop(when + decay + 0.02);
        }

        metal(when, vel, freqs, hp, decay, peak) {
            const c = this.ctx;
            const f = c.createBiquadFilter();
            f.type = 'highpass'; f.frequency.value = hp;
            const g = c.createGain();
            g.gain.setValueAtTime(Math.max(0.0002, vel * peak), when);
            g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
            f.connect(g); g.connect(this.bus);
            freqs.forEach(fr => {
                const o = c.createOscillator();
                o.type = 'square'; o.frequency.value = fr;
                o.connect(f);
                o.start(when); o.stop(when + decay + 0.02);
            });
        }

        hit(voice, when, vel) {
            switch (voice) {
                case 'k':
                    this.toneHit(when, vel, 'sine', 150, 48, 0.07, 0.30, 0.7);
                    this.noiseHit(when, vel, 'lowpass', 1800, 0.7, 0.012, 0.25);
                    break;
                case 's':
                    this.noiseHit(when, vel, 'bandpass', 1900, 0.8, 0.16, 0.5);
                    this.toneHit(when, vel, 'triangle', 190, 150, 0.05, 0.10, 0.4);
                    break;
                case 'r':   // side stick
                    this.toneHit(when, vel, 'triangle', 520, 480, 0.02, 0.045, 0.5);
                    this.noiseHit(when, vel, 'bandpass', 2600, 1.2, 0.035, 0.35);
                    break;
                case 'c': {   // hand clap: three short bursts
                    this.noiseHit(when, vel, 'bandpass', 1300, 1.4, 0.02, 0.45);
                    this.noiseHit(when + 0.011, vel, 'bandpass', 1300, 1.4, 0.02, 0.45);
                    this.noiseHit(when + 0.022, vel, 'bandpass', 1300, 1.4, 0.14, 0.5);
                    break;
                }
                case 'h':
                    if (this.openHat) { this.openHat.gain.setTargetAtTime(0, when, 0.005); this.openHat = null; }
                    this.noiseHit(when, vel, 'highpass', 7200, 0.7, 0.04, 0.32);
                    break;
                case 'p':   // pedal hi-hat
                    if (this.openHat) { this.openHat.gain.setTargetAtTime(0, when, 0.005); this.openHat = null; }
                    this.noiseHit(when, vel, 'bandpass', 5500, 0.9, 0.05, 0.4);
                    break;
                case 'o':
                    this.openHat = this.noiseHit(when, vel, 'highpass', 6500, 0.7, 0.24, 0.3);
                    break;
                case 'd':   // ride
                    this.metal(when, vel, [3300, 4400, 5300, 6700], 4200, 0.5, 0.07);
                    this.noiseHit(when, vel, 'highpass', 8000, 0.7, 0.12, 0.09);
                    break;
                case 't1': this.toneHit(when, vel, 'sine', 230, 165, 0.09, 0.3, 0.6); break;
                case 't2': this.toneHit(when, vel, 'sine', 170, 118, 0.1, 0.34, 0.65); break;
                case 't3': this.toneHit(when, vel, 'sine', 120, 78, 0.12, 0.4, 0.75); break;
                case 'w':   // shaker
                    this.noiseHit(when, vel, 'bandpass', 6500, 1.0, 0.045, 0.28);
                    break;
                case 'cb':  // cowbell
                    this.metal(when, vel, [562, 845], 500, 0.16, 0.12);
                    break;
                case 'cl':  // clave
                    this.toneHit(when, vel, 'sine', 2500, 2450, 0.01, 0.06, 0.5);
                    this.toneHit(when, vel, 'triangle', 1900, 1900, 0.01, 0.03, 0.25);
                    break;
                case 'cg':  // conga
                    this.toneHit(when, vel, 'sine', 340, 255, 0.04, 0.16, 0.55);
                    this.noiseHit(when, vel, 'bandpass', 1500, 1.0, 0.02, 0.15);
                    break;
                default: break;
            }
        }

        dispose() {
            const t = this.ctx.currentTime;
            this.bus.gain.cancelScheduledValues(t);
            this.bus.gain.setTargetAtTime(0, t, 0.008);
            setTimeout(() => { try { this.bus.disconnect(); } catch (e) {} }, 120);
        }
    }

    const BASS_TONES = {
        upright: { a: 'triangle', b: 'sine',     lp: 650,  lpEnv: 1.6, sustain: 0.45, tau: 0.22, peak: 0.55 },
        finger:  { a: 'sawtooth', b: 'sine',     lp: 520,  lpEnv: 2.2, sustain: 0.55, tau: 0.35, peak: 0.45 },
        pick:    { a: 'sawtooth', b: 'square',   lp: 900,  lpEnv: 2.0, sustain: 0.7,  tau: 0.5,  peak: 0.32 },
        synth:   { a: 'sawtooth', b: 'square',   lp: 380,  lpEnv: 5.0, sustain: 0.5,  tau: 0.12, peak: 0.34 },
        sub:     { a: 'sine',     b: 'triangle', lp: 420,  lpEnv: 1.2, sustain: 0.85, tau: 0.8,  peak: 0.6 }
    };

    class Bass {
        constructor(ctx, destination) {
            this.ctx = ctx;
            this.bus = ctx.createGain();
            this.bus.gain.value = 1.0;
            this.bus.connect(destination);
        }

        note(midi, when, dur, vel, toneId) {
            const c = this.ctx;
            const t = BASS_TONES[toneId] || BASS_TONES.finger;
            const freq = 440 * Math.pow(2, (midi - 69) / 12);
            const end = when + Math.max(0.05, dur);

            const o1 = c.createOscillator();
            o1.type = t.a; o1.frequency.value = freq;
            const o2 = c.createOscillator();
            o2.type = t.b; o2.frequency.value = freq;
            const g2 = c.createGain();
            g2.gain.value = 0.6;

            const lp = c.createBiquadFilter();
            lp.type = 'lowpass';
            lp.Q.value = 0.9;
            lp.frequency.setValueAtTime(t.lp * t.lpEnv, when);
            lp.frequency.setTargetAtTime(t.lp, when, 0.07);

            const g = c.createGain();
            const peak = Math.max(0.001, vel * t.peak);
            g.gain.setValueAtTime(0.0001, when);
            g.gain.linearRampToValueAtTime(peak, when + 0.006);
            g.gain.setTargetAtTime(peak * t.sustain, when + 0.006, t.tau);
            g.gain.setTargetAtTime(0, end, 0.018);

            o1.connect(lp); o2.connect(g2); g2.connect(lp);
            lp.connect(g); g.connect(this.bus);
            o1.start(when); o2.start(when);
            o1.stop(end + 0.2); o2.stop(end + 0.2);
        }

        dispose() {
            const t = this.ctx.currentTime;
            this.bus.gain.cancelScheduledValues(t);
            this.bus.gain.setTargetAtTime(0, t, 0.008);
            setTimeout(() => { try { this.bus.disconnect(); } catch (e) {} }, 120);
        }
    }

    window.StrumpadRhythm = {
        FEELS, STYLE_FEEL, STEPS_PER_BEAT,
        feelIdFor, stepOffset, planDrums, planBass, bassRoot,
        DrumKit, Bass
    };
})();
