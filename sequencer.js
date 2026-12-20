/**
 * StrumPad Chord Sequencer
 *
 * Add-on module loaded after app.js. It does not modify app.js: it reads the
 * progression state and calls selectChord() / audio.strumChord() exactly as a
 * click on the chord matrix does, so Strum, Arpeggiator, Drone, Smooth Voicing
 * and the progression highlights all keep working as before.
 *
 * Model: one chord per bar, bars divided into beats, the sequence loops.
 * Timing: tempo is integrated on the Web Audio clock (audio.ctx.currentTime),
 * so tempo changes are continuous and the pace does not depend on timer drift.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Typical tempo (BPM) and meter per style.
    // One chord = one bar, so the values are tuned for a natural chord-change
    // pace (about 1.5 - 3 s per chord). They are editable estimates.
    // ------------------------------------------------------------------
    const GENRE_DEFAULTS = {
        'Classical & Traditional': { bpm: 80,  beats: 4 },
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
        'Classical & Traditional/Pachelbel':         { bpm: 100 },
        'Classical & Traditional/Romanesca':         { bpm: 90 },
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
    const TICK_MS = 10;      // scheduler wake-up interval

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
                audioToggle: $('toggle-audio')
            };

            this.tempoFactor = 1.0;
            this.meta = null;          // meta of the selected style (when not playing)
            this.playing = false;

            // Playback snapshot (taken when Play is pressed)
            this.steps = [];
            this.beats = 4;
            this.baseBpm = 100;
            this.beatPos = 0;
            this.barCount = 0;
            this.lastT = 0;
            this.tickTimer = null;
            this.rafId = null;

            // Rendered bar elements
            this.barEls = [];
            this.beatEls = [];
            this.activeBar = -1;
            this.activeBeat = -1;
        }

        init() {
            const e = this.el;
            if (!e.bars || !e.play || !e.knob) return;

            this.bindKnob();
            e.play.addEventListener('click', () => (this.playing ? this.stop() : this.play()));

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
                this.renderBars(activeProgressionSteps.map(s => s.main), this.meta.beats, true);
                this.setStatus('Key of ' + currentKeyRoot + '. Press Play to start the sequence.');
            } else {
                // Key unknown yet: show the Roman numerals of the style
                const degrees = parseProgressionPattern(pattern, 'C').map(s => s.mainDegree);
                this.renderBars(degrees, this.meta.beats, false);
                this.setStatus('Press the first chord of the progression to set the key.');
            }

            this.el.info.textContent = style + ' · ' + this.meta.beats + '/4 · typical ' + this.meta.bpm + ' BPM';
            this.el.play.disabled = !ready;
            this.el.now.textContent = '';
            this.updateTempoDisplay();
        }

        renderBars(labels, beats, isChord) {
            const container = this.el.bars;
            container.innerHTML = '';
            this.barEls = [];
            this.beatEls = [];
            this.activeBar = -1;
            this.activeBeat = -1;

            labels.forEach((label, i) => {
                const bar = document.createElement('div');
                bar.className = 'seq-bar';

                const num = document.createElement('span');
                num.className = 'seq-bar-num';
                num.textContent = String(i + 1);
                bar.appendChild(num);

                const chord = document.createElement('div');
                chord.className = 'seq-bar-chord' + (isChord ? '' : ' is-degree');
                chord.textContent = label;
                bar.appendChild(chord);

                const beatsWrap = document.createElement('div');
                beatsWrap.className = 'seq-beats';
                const dots = [];
                for (let b = 0; b < beats; b++) {
                    const dot = document.createElement('span');
                    dot.className = 'seq-beat';
                    beatsWrap.appendChild(dot);
                    dots.push(dot);
                }
                bar.appendChild(beatsWrap);

                container.appendChild(bar);
                this.barEls.push(bar);
                this.beatEls.push(dots);
            });
        }

        setActive(barIdx, beatIdx) {
            if (barIdx !== this.activeBar) {
                if (this.barEls[this.activeBar]) this.barEls[this.activeBar].classList.remove('is-active');
                if (this.barEls[barIdx]) this.barEls[barIdx].classList.add('is-active');
            }
            if (barIdx !== this.activeBar || beatIdx !== this.activeBeat) {
                const prev = this.beatEls[this.activeBar];
                if (prev && prev[this.activeBeat]) prev[this.activeBeat].classList.remove('is-active');
                const cur = this.beatEls[barIdx];
                if (cur && cur[beatIdx]) cur[beatIdx].classList.add('is-active');
            }
            this.activeBar = barIdx;
            this.activeBeat = beatIdx;
        }

        clearActive() {
            this.setActive(-1, -1);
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
            this.steps = activeProgressionSteps.map(s => s.main);
            this.beats = this.meta.beats;
            this.baseBpm = this.meta.bpm;
            resetProgressionState();

            this.playing = true;
            this.barCount = 0;
            this.beatPos = 0;
            this.lastT = audio.ctx.currentTime;

            this.el.play.textContent = '■ Stop';
            this.el.play.classList.add('is-playing');
            this.el.play.setAttribute('aria-pressed', 'true');
            this.setStatus('Playing.');

            this.triggerBar(0, true);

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

            // The arpeggiator and the drone never end by themselves; plain chords and
            // strums are left to ring out through their release.
            if (audio.arpMode || audio.droneMode) audio.stopAll();

            this.el.play.textContent = '▶ Play';
            this.el.play.classList.remove('is-playing');
            this.el.play.setAttribute('aria-pressed', 'false');

            this.clearActive();
            this.refresh();
        }

        // Integrates the tempo on the audio clock and fires the chord at each bar line
        tick() {
            if (!audio.audioActive || !audio.ctx) {
                this.stop();
                return;
            }
            const t = audio.ctx.currentTime;
            const dt = t - this.lastT;
            this.lastT = t;
            if (dt <= 0) return;

            this.beatPos += dt * this.currentBpm() / 60;
            const bar = Math.floor(this.beatPos / this.beats);

            if (bar > this.barCount) {
                // After a stall several bar lines may have been crossed: walk through every
                // step (to keep the progression tracker in order) but play only the last chord.
                for (let b = this.barCount + 1; b <= bar; b++) {
                    this.triggerBar(b % this.steps.length, b === bar);
                }
                this.barCount = bar;
            }
        }

        triggerBar(index, audible) {
            const resolved = resolveChord(this.steps[index]);
            if (!resolved) return;
            selectChord(resolved.root, resolved.row);
            if (audible) audio.strumChord(currentStrumNotes);
            this.el.now.textContent = 'Bar ' + (index + 1) + '/' + this.steps.length + ' · ' + this.steps[index];
        }

        // Visual playhead, interpolated between scheduler ticks
        frame() {
            if (!this.playing) return;
            const ahead = Math.max(0, audio.ctx.currentTime - this.lastT);
            const pos = this.beatPos + ahead * this.currentBpm() / 60;
            const bar = Math.floor(pos / this.beats);
            const beat = Math.min(this.beats - 1, Math.floor(pos - bar * this.beats));
            this.setActive(bar % this.steps.length, beat);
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
