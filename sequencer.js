/**
 * StrumPad Chord Sequencer
 *
 * Add-on module loaded after app.js. It does not modify app.js: it reads the
 * progression state and calls selectChord() / audio.strumChord() exactly as a
 * click on the chord matrix does, so Strum, Arpeggiator, Drone, Smooth Voicing
 * and the progression highlights all keep working as before.
 *
 * Rhythm section: rhythm.js (drums and bass, both switchable).
 * Model: each chord of the style lasts one bar. A bar has 'beats' squares (4 in
 * 4/4, 3 in 3/4), each showing the chord, and the chord is struck on every beat.
 * Bars follow the order of the progression, which loops after the last bar.
 * Timing: tempo is integrated on the Web Audio clock (audio.ctx.currentTime),
 * so tempo changes are continuous and the pace does not depend on timer drift.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Typical tempo (BPM) and meter per style.
    // BPM is the beat rate; a chord lasts one bar.
    // The values are estimates of the typical tempo of each style; the tempo
    // knob (50 - 150 %) slows them down or speeds them up.
    // ------------------------------------------------------------------
    const GENRE_DEFAULTS = {
        'Classical & Traditional': { bpm: 72,  beats: 4 },
        'Jazz & Dixieland':        { bpm: 120, beats: 4 },
        'Pop & Rock':              { bpm: 110, beats: 4 },
        'Country & Folk':          { bpm: 100, beats: 4 },
        'Blues':                   { bpm: 90,  beats: 4 },
        'Funk & Disco':            { bpm: 105, beats: 4 },
        'Heavy Metal & Hard Rock': { bpm: 130, beats: 4 },
        'Gospel & Soul':           { bpm: 76,  beats: 4 },
        'Latin & Salsa':           { bpm: 100, beats: 4 },
        'Other Styles':            { bpm: 90,  beats: 4 }
    };

    const STYLE_OVERRIDES = {
        'Classical & Traditional/Pachelbel':         { bpm: 60 },
        'Classical & Traditional/Romanesca':         { bpm: 80 },
        'Classical & Traditional/Diminished Cadence': { bpm: 72 },
        'Jazz & Dixieland/Dixieland Loop':           { bpm: 150 },
        'Jazz & Dixieland/Rhythm Changes':           { bpm: 140 },
        'Jazz & Dixieland/Minor Jazz Cadence':       { bpm: 110 },
        'Jazz & Dixieland/Backdoor Progression':     { bpm: 110 },
        'Pop & Rock/Mixolydian Rock':                { bpm: 120 },
        'Pop & Rock/Rock Anthem':                    { bpm: 120 },
        'Pop & Rock/Descending Pop':                 { bpm: 90 },
        'Country & Folk/Country Waltz':              { bpm: 120, beats: 3 },
        'Country & Folk/Bluegrass Breakdown':        { bpm: 140 },
        'Blues/Quick Change Blues':                  { bpm: 100 },
        'Blues/Minor Blues':                         { bpm: 80 },
        'Blues/Jazz Blues':                          { bpm: 120 },
        'Funk & Disco/Disco Vamp':                   { bpm: 120 },
        'Funk & Disco/Disco Four-Chord':             { bpm: 120 },
        'Heavy Metal & Hard Rock/Power Metal':       { bpm: 120 },
        'Heavy Metal & Hard Rock/Metal Gallop':      { bpm: 140 },
        'Heavy Metal & Hard Rock/Doom Metal':        { bpm: 70 },
        'Gospel & Soul/Gospel Cascade':              { bpm: 80 },
        'Gospel & Soul/Soul Ballad':                 { bpm: 66 },
        'Latin & Salsa/Salsa Clave':                 { bpm: 160 },
        'Latin & Salsa/Classic Montuno':             { bpm: 150 },
        'Latin & Salsa/Bossa Nova':                  { bpm: 120 },
        'Other Styles/Reggae Groove':                { bpm: 76 },
        'Other Styles/Neo-Soul':                     { bpm: 84 },
        'Other Styles/Ambient Progression':          { bpm: 60 },
        'Other Styles/Cinematic':                    { bpm: 70 }
    };

    const TEMPO_MIN = 0.5;   // -50 %
    const TEMPO_MAX = 1.5;   // +50 %
    const TICK_MS = 10;       // scheduler wake-up interval
    const LOOKAHEAD = 0.05;   // seconds scheduled in advance on the audio clock
    const START_DELAY = 0.08; // delay between Play and the first beat
    const LATE_SEC = 0.03;    // steps older than this (page stalled) are skipped
    const R = window.StrumpadRhythm;
    const DRUM_LEVEL = 2.0;   // bus gains of the rhythm section (balance against the chords)
    const BASS_LEVEL = 0.8;

    // Each chord of the progression lasts one bar: it fills all the beats of that bar
    function expandBeats(labels, beats) {
        const out = [];
        labels.forEach(l => { for (let k = 0; k < beats; k++) out.push(l); });
        return out;
    }

    function metaFor(genre, style) {
        const base = GENRE_DEFAULTS[genre] || { bpm: 100, beats: 4 };
        return Object.assign({}, base, STYLE_OVERRIDES[genre + '/' + style] || {});
    }

    // Longest suffix first, so 'maj7' / 'dim7' / 'm7' win over '7' / 'm' / ''
    const CHORD_ROWS = MATRIX_ROWS.slice().sort((a, b) => b.suffix.length - a.suffix.length);

    function resolveChord(name) {
        for (const row of CHORD_ROWS) {
            if (!name.endsWith(row.suffix)) continue;
            const rootName = name.slice(0, name.length - row.suffix.length);
            const root = CIRCLE_OF_FIFTHS.find(r => r.name === rootName);
            if (root) return { root, row };
        }
        return null;
    }

    const $ = id => document.getElementById(id);

    class ChordSequencer {
        constructor() {
            this.el = {
                bars: $('seq-bars'),
                info: $('seq-info'),
                play: $('btn-seq-play'),
                knob: $('seq-knob'),
                dial: $('seq-knob-dial'),
                pct: $('seq-tempo-pct'),
                bpm: $('seq-tempo-bpm'),
                status: $('seq-status'),
                now: $('seq-now'),
                genre: $('select-genre'),
                style: $('select-style'),
                matrix: $('matrix-grid'),
                audioToggle: $('toggle-audio'),
                chords: $('btn-seq-chords'),
                drums: $('btn-seq-drums'),
                arpSpeed: $('slider-speed'),
                arpSpeedLbl: $('lbl-speed'),
                bassBtn: $('btn-seq-bass')
            };

            this.tempoFactor = 1.0;
            this.meta = null;          // meta of the selected style (when not playing)
            this.playing = false;
            this.chordsOn = true;
            this.drumsOn = true;
            this.bassOn = true;
            this.kit = null;
            this.bass = null;
            this.timers = new Set();

            // Playback snapshot (taken when Play is pressed)
            this.steps = [];           // one chord name per bar
            this.beats = 4;            // beats per bar
            this.baseBpm = 100;
            this.beatPos = 0;          // position in beats since Play
            this.beatCount = 0;        // index of the last beat already fired
            this.lastT = 0;
            this.tickTimer = null;
            this.rafId = null;

            // Rendered elements
            this.barEls = [];
            this.cellEls = [];         // one square per chord (beat)
            this.groupSize = 4;
            this.activeCell = -1;
            this.activeBar = -1;
        }

        init() {
            const e = this.el;
            if (!e.bars || !e.play || !e.knob) return;

            this.bindKnob();
            e.play.addEventListener('click', () => (this.playing ? this.stop() : this.play()));
            if (e.chords) e.chords.addEventListener('click', () => this.setSection('chords', !this.chordsOn));
            if (e.drums) e.drums.addEventListener('click', () => this.setSection('drums', !this.drumsOn));
            if (e.bassBtn) e.bassBtn.addEventListener('click', () => this.setSection('bass', !this.bassOn));

            const onSelection = () => {
                if (this.playing) this.stop();
                this.refresh();
            };
            if (e.genre) e.genre.addEventListener('change', onSelection);
            if (e.style) e.style.addEventListener('change', onSelection);

            // Runs after the button's own handler (the event bubbles up to the grid),
            // so the progression state is already updated when we read it.
            if (e.matrix) e.matrix.addEventListener('pointerdown', () => {
                if (!this.playing) this.refresh();
            });

            if (e.audioToggle) e.audioToggle.addEventListener('change', ev => {
                if (!ev.target.checked && this.playing) this.stop();
            });

            this.updateTempoDisplay();
            this.refresh();
        }

        // ------------------------------------------------------------
        // State -> display (only while stopped)
        // ------------------------------------------------------------
        isReady() {
            return !!this.meta && currentProgressionStepIndex >= 0 && activeProgressionSteps.length > 0;
        }

        refresh() {
            const genre = this.el.genre ? this.el.genre.value : '';
            const style = this.el.style ? this.el.style.value : '';
            const pattern = genre && style && GENRES_DATA[genre] ? GENRES_DATA[genre][style] : null;

            if (!pattern) {
                this.meta = null;
                this.renderBars(['—', '—', '—', '—'], 4, false);
                this.el.info.textContent = 'No style selected';
                this.setStatus('Select a genre and a style to load a progression.');
                this.el.play.disabled = true;
                this.el.now.textContent = '';
                this.updateTempoDisplay();
                return;
            }

            this.meta = metaFor(genre, style);
            const ready = this.isReady();

            if (ready) {
                this.renderBars(expandBeats(activeProgressionSteps.map(s => s.main), this.meta.beats), this.meta.beats, true);
                this.setStatus('Key of ' + currentKeyRoot + '. Press Play to start the sequence.');
            } else {
                // Key unknown yet: show the Roman numerals of the style
                const degrees = parseProgressionPattern(pattern, 'C').map(s => s.mainDegree);
                this.renderBars(expandBeats(degrees, this.meta.beats), this.meta.beats, false);
                this.setStatus('Press the first chord of the progression to set the key.');
            }

            this.el.info.textContent = style + ' · ' + this.meta.beats + '/4 · typical ' + this.meta.bpm + ' BPM';
            this.el.play.disabled = !ready;
            this.el.now.textContent = '';
            this.updateTempoDisplay();
        }

        // 'labels' holds one entry per BEAT (see expandBeats). Squares are grouped
        // in bars of 'beats' squares.
        renderBars(labels, beats, isChord) {
            const container = this.el.bars;
            container.innerHTML = '';
            this.barEls = [];
            this.cellEls = [];
            this.groupSize = beats;
            this.activeCell = -1;
            this.activeBar = -1;

            for (let start = 0; start < labels.length; start += beats) {
                const bar = document.createElement('div');
                bar.className = 'seq-bar';

                const num = document.createElement('span');
                num.className = 'seq-bar-num';
                num.textContent = String(start / beats + 1);
                bar.appendChild(num);

                const row = document.createElement('div');
                row.className = 'seq-bar-beats';

                for (let k = 0; k < beats; k++) {
                    const idx = start + k;
                    const cell = document.createElement('div');

                    if (idx < labels.length) {
                        const label = labels[idx];
                        cell.className = 'seq-beat';

                        const resolved = isChord ? resolveChord(label) : null;
                        // Same pastel colour as the matrix button of that chord quality
                        cell.classList.add(resolved ? resolved.row.btnClass : 'is-degree');

                        const text = document.createElement('span');
                        text.className = 'seq-beat-label' + (label.length >= 5 ? ' is-sm' : label.length === 4 ? ' is-md' : '');
                        text.textContent = label;
                        cell.appendChild(text);

                        const led = document.createElement('span');
                        led.className = 'seq-beat-led';
                        cell.appendChild(led);

                        cell.title = 'Beat ' + (idx + 1) + ': ' + label;
                        this.cellEls[idx] = cell;
                    } else {
                        cell.className = 'seq-beat is-empty';
                        cell.setAttribute('aria-hidden', 'true');
                    }
                    row.appendChild(cell);
                }

                bar.appendChild(row);
                container.appendChild(bar);
                this.barEls.push(bar);
            }
        }

        setActive(idx) {
            if (idx === this.activeCell) return;

            if (this.cellEls[this.activeCell]) this.cellEls[this.activeCell].classList.remove('active');
            if (this.barEls[this.activeBar]) this.barEls[this.activeBar].classList.remove('is-active');

            const cell = this.cellEls[idx];
            const barIdx = cell ? Math.floor(idx / this.groupSize) : -1;
            if (cell) cell.classList.add('active');
            if (this.barEls[barIdx]) this.barEls[barIdx].classList.add('is-active');

            this.activeCell = cell ? idx : -1;
            this.activeBar = barIdx;
        }

        clearActive() {
            this.setActive(-1);
        }

        setStatus(text) {
            this.el.status.textContent = text;
        }

        // ------------------------------------------------------------
        // Tempo knob (50 % - 150 % of the typical tempo)
        // ------------------------------------------------------------
        bindKnob() {
            const knob = this.el.knob;
            let startY = 0;
            let startFactor = 1;

            knob.addEventListener('pointerdown', ev => {
                ev.preventDefault();
                knob.focus();
                knob.setPointerCapture(ev.pointerId);
                startY = ev.clientY;
                startFactor = this.tempoFactor;
            });
            knob.addEventListener('pointermove', ev => {
                if (!knob.hasPointerCapture(ev.pointerId)) return;
                this.setTempo(startFactor + (startY - ev.clientY) / 200);
            });
            knob.addEventListener('wheel', ev => {
                ev.preventDefault();
                this.setTempo(this.tempoFactor + (ev.deltaY < 0 ? 0.01 : -0.01));
            }, { passive: false });
            knob.addEventListener('dblclick', () => this.setTempo(1.0));
            knob.addEventListener('keydown', ev => {
                const f = this.tempoFactor;
                let next = null;
                if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') next = f + 0.01;
                else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') next = f - 0.01;
                else if (ev.key === 'PageUp') next = f + 0.1;
                else if (ev.key === 'PageDown') next = f - 0.1;
                else if (ev.key === 'Home') next = TEMPO_MIN;
                else if (ev.key === 'End') next = TEMPO_MAX;
                else if (ev.key === 'Enter') next = 1.0;
                if (next !== null) {
                    ev.preventDefault();
                    this.setTempo(next);
                }
            });
        }

        setTempo(factor) {
            this.tempoFactor = Math.round(Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, factor)) * 100) / 100;
            this.updateTempoDisplay();
        }

        activeBaseBpm() {
            if (this.playing) return this.baseBpm;
            return this.meta ? this.meta.bpm : null;
        }

        currentBpm() {
            return this.baseBpm * this.tempoFactor;
        }

        updateTempoDisplay() {
            const pct = Math.round(this.tempoFactor * 100);
            const base = this.activeBaseBpm();
            const bpmText = base === null ? '— BPM' : Math.round(base * this.tempoFactor) + ' BPM';

            this.el.pct.textContent = pct + '%';
            this.el.bpm.textContent = bpmText;
            // -50 % .. +50 % maps to -135 .. +135 degrees
            this.el.dial.style.transform = 'rotate(' + ((this.tempoFactor - 1) / 0.5 * 135) + 'deg)';
            this.el.knob.setAttribute('aria-valuenow', String(pct));
            this.el.knob.setAttribute('aria-valuetext', pct + '% (' + bpmText + ')');
        }

        // ------------------------------------------------------------
        // Playback
        // ------------------------------------------------------------
        play() {
            if (this.playing || !this.isReady()) return;

            // Same as a matrix press: resume the audio context inside the user gesture
            if (audio.audioActive) audio.init();
            if (!audio.audioActive || !audio.ctx) {
                this.setStatus('Audio is OFF: switch it on to play the sequence.');
                return;
            }

            // Snapshot of the progression, then restart the progression tracker so that
            // the chords played by the sequencer walk through it from step 1.
            this.steps = activeProgressionSteps.map(s => s.main);   // one chord per bar
            this.beats = this.meta.beats;
            this.baseBpm = this.meta.bpm;
            this.stepsPerBar = this.beats * R.STEPS_PER_BEAT;
            this.feelId = R.feelIdFor(this.currentGenre(), this.currentStyle());
            this.buildPlan();
            resetProgressionState();

            // The arpeggiator is driven by the sequencer (4 notes per beat): a free-running
            // arpeggio started by hand before Play is stopped, and its speed slider is locked.
            if (audio.arpTimer) audio.stopArp();
            this.lockArpSpeed(true);

            const out = this.ensureOutput();
            this.kit = new R.DrumKit(audio.ctx, out);
            this.bass = new R.Bass(audio.ctx, out);
            this.kit.bus.gain.value = this.drumsOn ? DRUM_LEVEL : 0;
            this.bass.bus.gain.value = this.bassOn ? BASS_LEVEL : 0;

            this.playing = true;
            this.nextStep = 0;                 // next 16th-note step to schedule
            this.lastT = audio.ctx.currentTime;
            // position 0 is reached START_DELAY seconds from now
            this.beatPos = -START_DELAY * this.currentBpm() / 60;
            this.shownBeat = -1;
            this.timers = new Set();

            this.el.play.textContent = '■ Stop';
            this.el.play.classList.add('is-playing');
            this.el.play.setAttribute('aria-pressed', 'true');
            this.setStatus('Playing.');

            this.tick();
            this.tickTimer = setInterval(() => this.tick(), TICK_MS);
            this.rafId = requestAnimationFrame(() => this.frame());
        }

        stop() {
            if (!this.playing) return;
            this.playing = false;

            clearInterval(this.tickTimer);
            this.tickTimer = null;
            if (this.rafId !== null) cancelAnimationFrame(this.rafId);
            this.rafId = null;
            this.timers.forEach(t => clearTimeout(t));
            this.timers.clear();

            this.lockArpSpeed(false);

            // Drums and bass are cut at once, including the notes already queued
            if (this.kit) { this.kit.dispose(); this.kit = null; }
            if (this.bass) { this.bass.dispose(); this.bass = null; }

            // The arpeggiator and the drone never end by themselves; plain chords and
            // strums are left to ring out through their release.
            if (audio.arpMode || audio.droneMode) audio.stopAll();

            this.el.play.textContent = '▶ Play';
            this.el.play.classList.remove('is-playing');
            this.el.play.setAttribute('aria-pressed', 'false');

            this.clearActive();
            this.refresh();
        }

        // Drums and bass do not go through the chord compressor (which would squash them
        // and be ducked by every kick): they have their own volume node, which follows the
        // master volume, and both paths end in a common limiter.
        ensureOutput() {
            const ctx = audio.ctx;
            if (!this.out || this.out.ctx !== ctx) {
                const limiter = ctx.createDynamicsCompressor();
                limiter.threshold.value = -2;
                limiter.knee.value = 0;
                limiter.ratio.value = 20;
                limiter.attack.value = 0.001;
                limiter.release.value = 0.06;
                try { audio.compressor.disconnect(); } catch (e) {}
                // Soft clipper after the limiter: linear below 0.8, saturates towards 1.0,
                // so the sum of chords, drums and bass can never exceed full scale.
                const clip = ctx.createWaveShaper();
                const curve = new Float32Array(2049);
                for (let i = 0; i < curve.length; i++) {
                    const x = (i / 1024) - 1;
                    const ax = Math.abs(x);
                    curve[i] = ax <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((ax - 0.8) / 0.2));
                }
                clip.curve = curve;
                clip.oversample = '2x';
                audio.compressor.connect(limiter);
                limiter.connect(clip);
                clip.connect(ctx.destination);
                const gain = ctx.createGain();
                gain.gain.value = audio.volume;
                gain.connect(limiter);
                this.out = { ctx, limiter, clip, gain };
            }
            return this.out.gain;
        }

        // Arp Speed slider: disabled while the sequencer plays
        lockArpSpeed(locked) {
            const sl = this.el.arpSpeed;
            if (!sl) return;
            sl.disabled = locked;
            sl.style.opacity = locked ? '0.4' : '';
            sl.style.cursor = locked ? 'not-allowed' : '';
            sl.title = locked ? 'Locked while the sequencer plays: the arpeggiator is synchronised (4 notes per beat)' : '';
            if (this.el.arpSpeedLbl) this.el.arpSpeedLbl.textContent = locked ? 'synced' : sl.value + ' ms';
        }

        currentGenre() { return this.el.genre ? this.el.genre.value : ''; }
        currentStyle() { return this.el.style ? this.el.style.value : ''; }

        // Drum hits and bass notes of every bar, computed once per Play. The bass of each
        // bar looks at the chord of the next bar (the last bar looks at the first one).
        buildPlan() {
            const n = this.steps.length;
            const info = this.steps.map(name => {
                const r = resolveChord(name);
                return r ? { pc: ((r.root.midi % 12) + 12) % 12, iv: r.row.intervals } : { pc: 0, iv: [0, 4, 7] };
            });
            this.plan = this.steps.map((name, i) => ({
                drums: R.planDrums(this.feelId, this.stepsPerBar, n > 1 && i === n - 1),
                bass: R.planBass(this.feelId, i, this.stepsPerBar, info[i], info[(i + 1) % n])
            }));
        }

        setSection(which, on) {
            if (which === 'chords') this.chordsOn = on;
            else if (which === 'drums') this.drumsOn = on;
            else this.bassOn = on;
            const btn = which === 'chords' ? this.el.chords : (which === 'drums' ? this.el.drums : this.el.bassBtn);
            if (btn) {
                btn.setAttribute('aria-pressed', String(on));
                btn.classList.toggle('is-on', on);
            }
            if (which === 'chords') {
                // Chords off during playback: silence the chord voices (drone, held notes)
                if (!on && this.playing && audio.ctx) audio.stopAll();
                return;
            }
            // notes already queued (at most LOOKAHEAD seconds) are silenced too
            const node = which === 'drums' ? this.kit : this.bass;
            if (node && audio.ctx) {
                const t = audio.ctx.currentTime;
                node.bus.gain.cancelScheduledValues(t);
                node.bus.gain.setTargetAtTime(on ? (which === 'drums' ? DRUM_LEVEL : BASS_LEVEL) : 0, t, 0.006);
            }
        }

        // Schedules, on the audio clock, every step that falls inside the lookahead window.
        // The beat position is integrated from the audio clock, so tempo changes are continuous.
        tick() {
            if (!audio.audioActive || !audio.ctx) {
                this.stop();
                return;
            }
            const now = audio.ctx.currentTime;
            const dt = now - this.lastT;
            this.lastT = now;
            if (dt > 0) this.beatPos += dt * this.currentBpm() / 60;
            this.out.gain.gain.setTargetAtTime(audio.volume, now, 0.02);   // follow the master volume

            const bpm = this.currentBpm();
            const horizon = this.beatPos + LOOKAHEAD * bpm / 60;
            const feel = R.FEELS[this.feelId];

            for (;;) {
                const s = this.nextStep;
                // 'straight' = position on the plain 16th grid (chords and arpeggio, never swung);
                // 'pos' = position with the swing of the feel (drums and bass only). The swing
                // only delays a step, so the loop is driven by the straight position.
                const straight = s / R.STEPS_PER_BEAT;
                if (straight > horizon) break;
                const pos = straight + R.stepOffset(feel, s % this.stepsPerBar);
                const whenStraight = now + (straight - this.beatPos) * 60 / bpm;
                const when = now + (pos - this.beatPos) * 60 / bpm;
                this.scheduleStep(s, when, whenStraight, whenStraight < now - LATE_SEC);
                this.nextStep++;
            }
        }

        // 'late' = the step is already in the past (the page was stalled): the chord is still
        // selected, so that the progression tracker stays in order, but nothing is played.
        scheduleStep(s, when, whenStraight, late) {
            const i = s % this.stepsPerBar;
            const bar = Math.floor(s / this.stepsPerBar) % this.steps.length;
            const plan = this.plan[bar];

            if (i % R.STEPS_PER_BEAT === 0) this.scheduleChord(bar, i === 0, whenStraight, late);
            if (late) return;

            // Arpeggiator: one note on every 16th step, i.e. 4 per beat (16 per 4/4 bar),
            // locked to the sequencer tempo. Always straight: the swing of the feel is not applied.
            if (audio.arpMode && this.chordsOn) audio.scheduleArpStep(whenStraight);

            if (this.drumsOn && this.kit) {
                plan.drums[i].forEach(h => this.kit.hit(h.voice, when, h.vel));
            }
            const n = plan.bass[i];
            if (n && this.bassOn && this.bass) {
                const stepSec = 60 / this.currentBpm() / R.STEPS_PER_BEAT;
                const gate = R.FEELS[this.feelId].bassGate;
                this.bass.note(n.midi, when, n.len * stepSec * gate, 0.9, R.FEELS[this.feelId].bassTone);
            }
        }

        // Chord on the beat. The chord is selected on the first beat of the bar and, in
        // plain and Strum mode, struck again on every beat. Arpeggiator and Drone are
        // continuous modes: they are (re)started once per bar.
        scheduleChord(bar, isBarStart, when, late) {
            if (isBarStart) {
                const resolved = resolveChord(this.steps[bar]);
                if (!resolved) return;
                selectChord(resolved.root, resolved.row);
            }
            if (late) return;

            if (audio.arpMode) {
                // The arpeggio steps are scheduled by scheduleStep(). The note list follows
                // the chord; the pattern restarts from its first note at every bar.
                audio.updateArpNotes();
                if (isBarStart) audio.arpCurrentStep = 0;
                return;
            }
            if (!this.chordsOn) return;

            if (audio.droneMode) {
                if (!isBarStart) return;
                const delay = Math.max(0, (when - audio.ctx.currentTime) * 1000);
                const timer = setTimeout(() => {
                    this.timers.delete(timer);
                    if (this.playing && this.chordsOn) audio.strumChord(currentStrumNotes);
                }, delay);
                this.timers.add(timer);
            } else if (audio.strumMode) {
                const stepSec = audio.strumSpeedMs / 1000;
                currentStrumNotes.slice(0, 5).forEach((note, idx) => audio.playNote(note, 1.0, when + idx * stepSec));
            } else {
                currentStrumNotes.slice(0, 4).forEach(note => audio.playNote(note, 1.0, when));
            }
        }

        // Visual playhead, interpolated between scheduler ticks
        frame() {
            if (!this.playing) return;
            const ahead = Math.max(0, audio.ctx.currentTime - this.lastT);
            const pos = this.beatPos + ahead * this.currentBpm() / 60;
            if (pos >= 0) {
                const total = this.steps.length * this.beats;
                const beatIdx = Math.floor(pos) % total;
                this.setActive(beatIdx);
                if (beatIdx !== this.shownBeat) {
                    this.shownBeat = beatIdx;
                    const bar = Math.floor(beatIdx / this.beats);
                    this.el.now.textContent = 'Bar ' + (bar + 1) + ' · beat ' + (beatIdx % this.beats + 1) + ' · ' + this.steps[bar];
                }
            }
            this.rafId = requestAnimationFrame(() => this.frame());
        }
    }

    function start() {
        const sequencer = new ChordSequencer();
        sequencer.init();
        window.strumpadSequencer = sequencer;
    }

    // Registered after app.js, so its DOMContentLoaded handler (which builds the
    // matrix and the genre list) has already run when this one runs.
    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
