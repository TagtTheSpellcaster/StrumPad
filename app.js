// One-shot envelope model: the note is triggered once, holds the sustain level for a
// fixed time, then releases. The engine and the ADSR display share this value.
const ONE_SHOT_HOLD_SEC = 0.2;
// Fade used when a drone chord is replaced or stopped (avoids clicks)
const DRONE_FADE_SEC = 0.03;

/**
 * Web Audio API Engine Class for StrumPad Synth
 */
class WebAudioEngine {
    constructor() {
        this.ctx = null;
        this.masterGain = null;
        this.volume = Math.pow(0.8, 1.5);
        this.cutoffFreq = 6025;
        this.resonanceQ = 1.2;
        this.filterType = 'lowpass';
        this.initialized = false;
        this.audioActive = false;
        
        // Performance modes
        this.droneMode = false;
        this.strumMode = false;
        this.arpMode = false;

        // Independent Speeds
        this.strumSpeedMs = 35; // Strum Speed (10-80 ms)
        this.arpSpeedMs = 150;  // Arp Speed (50-400 ms)

        // Arpeggiator Config (Default: 1 Octave)
        this.arpPattern = 'up'; // 'up', 'down', 'updown', 'downup', 'random'
        this.arpOctaves = 1;    // 1, 2, 3, 4 (Default set to 1)
        this.arpRate = '4/4';   // '4/4', '3/4', '6/8'
        this.arpCurrentStep = 0;
        this.arpNotes = [];
        this.arpTimer = null;
        this.lastRandomNote = null;

        // Osc1 & Andrea's Osc2 Waveforms and Parameters
        this.waveform = 'sawtooth';
        this.osc2Waveform = 'sawtooth';
        this.osc2DetuneCents = 3;
        this.osc2Mix = 0.6;

        this.activeDroneNodes = [];

        // Polyphony management (non-drone voices) and audio-clock scheduling
        this.voices = [];          // { endTime, stealGain, oscillators[] }
        this.maxVoices = 48;       // hard cap on simultaneously alive voices
        this.compressor = null;
        this.suspendTimer = null;
        this.arpNextTime = 0;      // audio-clock time of the next arpeggio step
        this.arpLookahead = 0.06;  // seconds scheduled ahead of the audio clock
        this.arpTickMs = 20;       // scheduler wake-up interval

        // ADSR Envelope Parameters
        this.attackTime = 0.10;
        this.decayTime = 0.50;
        this.sustainLevel = 0.60;
        this.releaseTime = 1.20;

        // LFO Parameters
        this.lfoRate = 0.5;
        this.lfoDepth = 0.0;
        this.vibratoEnabled = false;
        this.tremoloEnabled = false;

        // Preset Octave Offset
        this.octaveOffset = 0;
    }

    init() {
        if (this.suspendTimer) {
            clearTimeout(this.suspendTimer);
            this.suspendTimer = null;
        }
        if (!this.initialized) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            this.ctx = new AudioCtx();

            this.masterGain = this.ctx.createGain();
            this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);

            // Master bus: gain -> compressor (limiter-like settings) -> output
            this.compressor = this.ctx.createDynamicsCompressor();
            this.compressor.threshold.setValueAtTime(-14, this.ctx.currentTime);
            this.compressor.knee.setValueAtTime(8, this.ctx.currentTime);
            this.compressor.ratio.setValueAtTime(12, this.ctx.currentTime);
            this.compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
            this.compressor.release.setValueAtTime(0.12, this.ctx.currentTime);

            this.masterGain.connect(this.compressor);
            this.compressor.connect(this.ctx.destination);

            this.initialized = true;
        }

        if (this.ctx && this.ctx.state === 'suspended') {
            this.ctx.resume();
        }
        this.audioActive = true;
    }

    setAudioState(active) {
        this.audioActive = active;
        if (!active) {
            this.stopAll();
            if (this.ctx) {
                // Suspend only after the short voice fade-out has been rendered
                if (this.suspendTimer) clearTimeout(this.suspendTimer);
                this.suspendTimer = setTimeout(() => {
                    this.suspendTimer = null;
                    if (!this.audioActive && this.ctx) {
                        try { this.ctx.suspend(); } catch (e) {}
                    }
                }, 250);
            }
        } else {
            this.init();
        }
    }

    stopAll() {
        this.stopArp();
        this.releaseAllVoices();

        const fadeStart = this.ctx ? this.ctx.currentTime : 0;
        this.activeDroneNodes.forEach(item => {
            try {
                if (item.releaseGain) {
                    item.releaseGain.gain.setTargetAtTime(0, fadeStart, DRONE_FADE_SEC / 3);
                }
                item.oscillators.forEach(osc => {
                    try { osc.stop(fadeStart + DRONE_FADE_SEC * 4); } catch (e) {}
                });
            } catch (e) {}
        });
        this.activeDroneNodes = [];
    }

    // Fast fade-out and stop of a single voice (also cancels not-yet-started voices)
    killVoice(voice, fadeSec = 0.02) {
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        try {
            voice.stealGain.gain.cancelScheduledValues(t);
            voice.stealGain.gain.setTargetAtTime(0, t, fadeSec / 3);
        } catch (e) {}
        voice.oscillators.forEach(osc => {
            try { osc.stop(t + fadeSec * 4); } catch (e) {}
        });
        voice.endTime = t + fadeSec * 4;
    }

    releaseAllVoices() {
        this.voices.forEach(v => this.killVoice(v));
        this.voices = [];
    }

    // Registers a voice and steals the oldest ones above the polyphony cap
    registerVoice(voice) {
        const now = this.ctx.currentTime;
        this.voices = this.voices.filter(v => v.endTime > now);
        while (this.voices.length >= this.maxVoices) {
            this.killVoice(this.voices.shift());
        }
        this.voices.push(voice);
    }

    setVolume(val) {
        const normalized = Math.max(0, Math.min(100, val)) / 100;
        this.volume = normalized === 0 ? 0 : Math.pow(normalized, 1.5);

        // Applied even while audio is OFF, so the level is correct when audio comes back.
        // setTargetAtTime has no dependency on the previous automation event.
        if (this.masterGain && this.ctx) {
            this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
        }
    }

    setFilter(type, cutoff, resonance) {
        this.filterType = type;
        this.cutoffFreq = cutoff;
        this.resonanceQ = resonance;
    }

    setLfo(rate, depth, vibrato, tremolo) {
        this.lfoRate = rate;
        this.lfoDepth = depth;
        this.vibratoEnabled = vibrato;
        this.tremoloEnabled = tremolo;
    }

    setDroneMode(enabled) {
        this.droneMode = enabled;
        if (enabled) {
            this.strumMode = false;
            this.arpMode = false;
            this.stopArp();
            this.stopAll();
        } else {
            // Interrompe immediatamente l'audio quando il drone viene disattivato
            this.stopAll();
        }
    }
    
    setStrumMode(enabled) {
        if (this.droneMode) return;
        this.strumMode = enabled;
        if (enabled) {
            this.arpMode = false;
            this.stopArp();
        }
    }

    setArpMode(enabled) {
        if (this.droneMode) return;
        this.arpMode = enabled;
        // Spegne i timer e il ciclo: resta in attesa della pressione del primo accordo
        this.stopArp();
    }

    setSpeedDelay(ms) {
        this.strumSpeedMs = ms;
    }

    setArpSpeed(ms) {
        this.arpSpeedMs = ms;
    }

    setArpConfig(pattern, octaves, rate) {
        if (pattern) this.arpPattern = pattern;
        if (octaves) this.arpOctaves = parseInt(octaves, 10);
        if (rate) this.arpRate = rate;

        if (this.arpMode && this.arpTimer) {
            this.updateArpNotes();
        }
    }

    setWaveform(type) {
        this.waveform = type;
    }

    setOsc2Parameters(waveform, detuneCents, mixVal) {
        if (waveform) this.osc2Waveform = waveform;
        if (detuneCents !== undefined) this.osc2DetuneCents = detuneCents;
        if (mixVal !== undefined) this.osc2Mix = Math.max(0, Math.min(1, mixVal));
    }

    setOctaveOffset(offset) {
        this.octaveOffset = offset || 0;
    }

    setAdsr(attack, decay, sustain, release) {
        this.attackTime = attack;
        this.decayTime = decay;
        this.sustainLevel = sustain;
        this.releaseTime = release;
    }

    playNote(midiNote, gainMultiplier = 1.0, when = null) {
        if (!this.audioActive || !this.ctx) return;

        // 'now' is the voice start time: audio-clock time passed by the caller, or immediate
        const now = (when !== null && when > this.ctx.currentTime) ? when : this.ctx.currentTime;
        const actualMidiNote = midiNote + this.octaveOffset;
        const freq = 440 * Math.pow(2, (actualMidiNote - 69) / 12);

        if (this.droneMode) {
            const pipeHarmonics = [
                { mult: 0.5, vol: 0.25 },
                { mult: 1.0, vol: 0.35 },
                { mult: 2.0, vol: 0.18 },
                { mult: 3.0, vol: 0.08 },
                { mult: 4.0, vol: 0.04 }
            ];

            const voiceGain = this.ctx.createGain();
            voiceGain.gain.setValueAtTime(0.0001, now);
            voiceGain.gain.linearRampToValueAtTime(0.3 * gainMultiplier, now + Math.max(0.05, this.attackTime));

            const filter = this.ctx.createBiquadFilter();
            filter.type = this.filterType;
            filter.frequency.setValueAtTime(this.cutoffFreq, now);
            filter.Q.setValueAtTime(this.resonanceQ, now);

            const oscList = [];
            pipeHarmonics.forEach(h => {
                const osc = this.ctx.createOscillator();
                osc.type = (h.mult === 1.0 || h.mult === 0.5) ? 'sine' : 'triangle';
                osc.frequency.setValueAtTime(freq * h.mult, now);

                const hGain = this.ctx.createGain();
                hGain.gain.value = h.vol;

                osc.connect(hGain);
                hGain.connect(filter);
                osc.start(now);
                oscList.push(osc);
            });

            // releaseGain: dedicated node for the fade-out (no other automation on it)
            const releaseGain = this.ctx.createGain();
            filter.connect(voiceGain);
            voiceGain.connect(releaseGain);
            releaseGain.connect(this.masterGain);

            this.activeDroneNodes.push({
                oscillators: oscList,
                gain: voiceGain,
                releaseGain: releaseGain
            });
        } else {
            const osc1 = this.ctx.createOscillator();
            osc1.type = this.waveform;
            osc1.frequency.setValueAtTime(freq, now);

            const osc2 = this.ctx.createOscillator();
            osc2.type = this.osc2Waveform;
            
            const detunedFreq = freq * Math.pow(2, this.osc2DetuneCents / 1200);
            osc2.frequency.setValueAtTime(detunedFreq, now);

            // Normalised oscillator mix: osc1 + osc2 never exceed unity peak
            const mixNorm = 1 / (1 + this.osc2Mix);
            const osc1GainNode = this.ctx.createGain();
            osc1GainNode.gain.setValueAtTime(mixNorm, now);
            const osc2GainNode = this.ctx.createGain();
            osc2GainNode.gain.setValueAtTime(this.osc2Mix * mixNorm, now);

            const filter = this.ctx.createBiquadFilter();
            filter.type = this.filterType;
            filter.Q.setValueAtTime(this.resonanceQ, now);

            if (this.filterType === 'lowpass') {
                filter.frequency.setValueAtTime(200, now);
                filter.frequency.linearRampToValueAtTime(this.cutoffFreq, now + this.attackTime);
                filter.frequency.exponentialRampToValueAtTime(
                    Math.max(50, this.cutoffFreq * this.sustainLevel), 
                    now + this.attackTime + this.decayTime
                );
            } else {
                filter.frequency.setValueAtTime(this.cutoffFreq, now);
            }

            const voiceGain = this.ctx.createGain();
            const peakGain = 0.5 * gainMultiplier;
            const sustainGain = Math.max(0.0001, peakGain * this.sustainLevel);

            voiceGain.gain.setValueAtTime(0.0001, now);
            voiceGain.gain.linearRampToValueAtTime(peakGain, now + this.attackTime);
            voiceGain.gain.exponentialRampToValueAtTime(sustainGain, now + this.attackTime + this.decayTime);

            const noteDuration = this.attackTime + this.decayTime + ONE_SHOT_HOLD_SEC;
            voiceGain.gain.setValueAtTime(sustainGain, now + noteDuration);
            voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + noteDuration + this.releaseTime);

            let lfoNode = null;
            let tremoloNode = null;
            if (this.lfoDepth > 0 && (this.vibratoEnabled || this.tremoloEnabled)) {
                const lfo = this.ctx.createOscillator();
                lfoNode = lfo;
                lfo.frequency.setValueAtTime(this.lfoRate, now);

                if (this.vibratoEnabled) {
                    const vibratoGain = this.ctx.createGain();
                    vibratoGain.gain.setValueAtTime((this.lfoDepth / 100) * 0.03 * freq, now);
                    lfo.connect(vibratoGain);
                    vibratoGain.connect(osc1.frequency);
                    vibratoGain.connect(osc2.frequency);
                }

                if (this.tremoloEnabled) {
                    // Multiplicative amplitude modulation, in series after the envelope:
                    // the gain swings between (1 - depth) and 1, so the release tail stays silent
                    const m = this.lfoDepth / 100;
                    tremoloNode = this.ctx.createGain();
                    tremoloNode.gain.setValueAtTime(1 - m / 2, now);
                    const tremoloAmount = this.ctx.createGain();
                    tremoloAmount.gain.setValueAtTime(m / 2, now);
                    lfo.connect(tremoloAmount);
                    tremoloAmount.connect(tremoloNode.gain);
                }

                lfo.start(now);
                lfo.stop(now + noteDuration + this.releaseTime + 0.1);
            }

            osc1.connect(osc1GainNode);
            osc1GainNode.connect(filter);
            osc2.connect(osc2GainNode);
            osc2GainNode.connect(filter);

            // stealGain: separate node used only for fast fades (voice stealing / stop)
            const stealGain = this.ctx.createGain();
            filter.connect(voiceGain);
            if (tremoloNode) {
                voiceGain.connect(tremoloNode);
                tremoloNode.connect(stealGain);
            } else {
                voiceGain.connect(stealGain);
            }
            stealGain.connect(this.masterGain);

            osc1.start(now);
            osc2.start(now);
            const totalTime = noteDuration + this.releaseTime + 0.1;
            osc1.stop(now + totalTime);
            osc2.stop(now + totalTime);

            this.registerVoice({
                endTime: now + totalTime,
                stealGain,
                oscillators: lfoNode ? [osc1, osc2, lfoNode] : [osc1, osc2]
            });
        }
    }

    // Cyclic Arpeggiator Engine
    startArp() {
        this.stopArp();
        this.arpCurrentStep = 0;
        this.updateArpNotes();
        this.arpNextTime = this.ctx ? this.ctx.currentTime + 0.005 : 0;
        this.runArpCycle();
    }

    stopArp() {
        if (this.arpTimer) {
            clearTimeout(this.arpTimer);
            this.arpTimer = null;
        }
        this.arpCurrentStep = 0;
    }

    updateArpNotes() {
        if (!currentStrumNotes || !currentStrumNotes.length) return;

        // Base voicing notes (4 notes standard or smooth voicing output)
        const baseVoicing = currentStrumNotes.slice(0, 4);
        let expanded = [];

        for (let oct = 0; oct < this.arpOctaves; oct++) {
            baseVoicing.forEach(n => expanded.push(n + (oct * 12)));
        }

        // RIMOZIONE DUPLICATI TRA OTTAVE (Set)
        const sortedAsc = [...new Set(expanded)].sort((a, b) => a - b);
        const sortedDesc = [...sortedAsc].reverse();

        switch (this.arpPattern) {
            case 'up':
                this.arpNotes = sortedAsc;
                break;
            case 'down':
                this.arpNotes = sortedDesc;
                break;
            case 'updown':
                if (sortedAsc.length <= 2) {
                    this.arpNotes = sortedAsc;
                } else {
                    const middleAsc = sortedAsc.slice(1, -1);
                    this.arpNotes = [...sortedAsc, ...middleAsc.reverse()];
                }
                break;
            case 'downup':
                if (sortedDesc.length <= 2) {
                    this.arpNotes = sortedDesc;
                } else {
                    const middleDesc = sortedDesc.slice(1, -1);
                    this.arpNotes = [...sortedDesc, ...middleDesc.reverse()];
                }
                break;
            case 'random':
                this.arpNotes = sortedAsc;
                break;
            default:
                this.arpNotes = sortedAsc;
        }
    }

    // Schedules one arpeggio step at an exact audio-clock time
    scheduleArpStep(when) {
        if (!this.arpNotes || this.arpNotes.length === 0) return;

        let noteToPlay;

        if (this.arpPattern === 'random') {
            let candidates = this.arpNotes;
            if (candidates.length > 1 && this.lastRandomNote !== null) {
                candidates = candidates.filter(n => n !== this.lastRandomNote);
            }
            noteToPlay = candidates[Math.floor(Math.random() * candidates.length)];
            this.lastRandomNote = noteToPlay;
        } else {
            const noteIndex = this.arpCurrentStep % this.arpNotes.length;
            noteToPlay = this.arpNotes[noteIndex];
        }

        // Metric Accent Gain Calculation
        let accentMultiplier = 1.0;
        if (this.arpRate === '4/4') {
            if (this.arpCurrentStep % 4 === 0) accentMultiplier = 1.35;
        } else if (this.arpRate === '3/4') {
            if (this.arpCurrentStep % 3 === 0) accentMultiplier = 1.35;
        } else if (this.arpRate === '6/8') {
            const subStep = this.arpCurrentStep % 6;
            if (subStep === 0) accentMultiplier = 1.40;
            else if (subStep === 3) accentMultiplier = 1.20;
        }

        this.playNote(noteToPlay, accentMultiplier, when);
        this.arpCurrentStep++;
    }

    // Lookahead scheduler: a short timer wakes up often and schedules every step
    // that falls inside the lookahead window, timestamped on the audio clock.
    runArpCycle() {
        if (!this.arpMode || !this.audioActive || !this.ctx) return;

        const now = this.ctx.currentTime;
        if (this.arpNextTime < now) this.arpNextTime = now; // resync after a stall

        const horizon = now + this.arpLookahead;
        while (this.arpNextTime < horizon) {
            this.scheduleArpStep(this.arpNextTime);
            this.arpNextTime += Math.max(0.02, this.arpSpeedMs / 1000);
        }

        this.arpTimer = setTimeout(() => {
            this.runArpCycle();
        }, this.arpTickMs);
    }

    strumChord(midiNotes) {
        if (!this.audioActive || !this.ctx) return;

        if (this.droneMode) {
            this.stopAll();
            const chordNotes = midiNotes.slice(0, 4);
            chordNotes.forEach(note => this.playNote(note));
        } else if (this.arpMode) {
            // Aggiorna le note dell'arpeggio
            this.updateArpNotes();
            // Fa partire il ciclo continuo SOLO se non è già in esecuzione
            if (!this.arpTimer) {
                this.startArp();
            }
        } else if (this.strumMode) {
            const notes = midiNotes.slice(0, 5);
            const t0 = this.ctx.currentTime;
            const stepSec = this.strumSpeedMs / 1000;
            notes.forEach((note, idx) => {
                this.playNote(note, 1.0, t0 + idx * stepSec);
            });
        } else {
            const notes = midiNotes.slice(0, 4);
            notes.forEach(note => this.playNote(note));
        }
    }
}

/**
 * AdsrCanvasRenderer Class
 */
class AdsrCanvasRenderer {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.cssWidth = 0;
        this.cssHeight = 0;
        this.lastParams = null;
        this.resize();

        const parent = canvas.parentElement;
        if (parent && typeof ResizeObserver !== 'undefined') {
            this.observer = new ResizeObserver(() => this.resize());
            this.observer.observe(parent);
        } else {
            window.addEventListener('resize', () => this.resize());
        }
    }

    resize() {
        if (!this.canvas || !this.canvas.parentElement) return;
        const parent = this.canvas.parentElement;
        // clientWidth/Height = padding box, which is what the absolutely positioned canvas covers
        const cssW = parent.clientWidth;
        const cssH = parent.clientHeight;
        if (!cssW || !cssH) return;

        const dpr = window.devicePixelRatio || 1;
        this.cssWidth = cssW;
        this.cssHeight = cssH;
        this.canvas.width = Math.round(cssW * dpr);
        this.canvas.height = Math.round(cssH * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // Resizing clears the canvas: redraw the last envelope
        if (this.lastParams) this.draw(...this.lastParams);
    }

    // One-shot envelope: attack -> decay -> fixed hold at the sustain level -> release.
    // The horizontal axis is real time, so the shape matches what the engine plays.
    draw(attack, decay, sustain, release) {
        this.lastParams = [attack, decay, sustain, release];
        const width = this.cssWidth;
        const height = this.cssHeight;
        if (!width || !height) return;
        const ctx = this.ctx;

        ctx.fillStyle = '#020803';
        ctx.fillRect(0, 0, width, height);

        ctx.strokeStyle = 'rgba(0, 60, 20, 0.4)';
        ctx.lineWidth = 1;

        const gridStepX = width / 10;
        for (let x = 0; x < width; x += gridStepX) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
        }

        const gridStepY = height / 6;
        for (let y = 0; y < height; y += gridStepY) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
            ctx.stroke();
        }

        const padX = 10;
        const padTop = 18;
        const padBottom = 12;
        const drawW = width - (padX * 2);
        const drawH = height - padTop - padBottom;

        const hold = ONE_SHOT_HOLD_SEC;
        const total = attack + decay + hold + release;
        const attackW = (attack / total) * drawW;
        const decayW = (decay / total) * drawW;
        const holdW = (hold / total) * drawW;
        const releaseW = (release / total) * drawW;

        const x0 = padX;
        const y0 = height - padBottom;

        const x1 = x0 + attackW;
        const y1 = padTop;

        const x2 = x1 + decayW;
        const y2 = y0 - (sustain * drawH);

        const x3 = x2 + holdW;
        const y3 = y2;

        const x4 = x3 + releaseW;
        const y4 = y0;

        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x3, y3);
        ctx.lineTo(x4, y4);
        ctx.lineTo(x4, y0);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, padTop, 0, y0);
        grad.addColorStop(0, 'rgba(0, 255, 102, 0.25)');
        grad.addColorStop(1, 'rgba(0, 255, 102, 0.0)');
        ctx.fillStyle = grad;
        ctx.fill();

        // Note-off marker: the end of the fixed hold, where the release starts
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(0, 255, 102, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x3, padTop);
        ctx.lineTo(x3, y0);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x3, y3);
        ctx.lineTo(x4, y4);

        ctx.strokeStyle = '#00ff66';
        ctx.lineWidth = 2.5;
        ctx.shadowColor = '#00ff66';
        ctx.shadowBlur = 8;
        ctx.stroke();
        ctx.shadowBlur = 0;

        [ {x: x1, y: y1}, {x: x2, y: y2}, {x: x3, y: y3} ].forEach(p => {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
        });

        // Labels: mode, total duration, segment letters (only where the segment is wide enough)
        ctx.font = '9px monospace';
        ctx.fillStyle = 'rgba(0, 255, 102, 0.8)';
        ctx.textAlign = 'left';
        ctx.fillText('ONE-SHOT', padX, 11);
        ctx.textAlign = 'right';
        ctx.fillText(`${total.toFixed(2)} s`, width - padX, 11);

        ctx.textAlign = 'center';
        [ ['A', x0, x1], ['D', x1, x2], ['S', x2, x3], ['R', x3, x4] ].forEach(([label, xa, xb]) => {
            if (xb - xa >= 10) ctx.fillText(label, (xa + xb) / 2, height - 2);
        });
        ctx.textAlign = 'left';
    }
}

// 8 Sound Presets Definitions
// osc2Waveform / osc2Detune (cents) / osc2Mix (%) set the second oscillator of each preset
const SYNTH_PRESETS = {
    PIANO: {
        waveform: 'triangle',
        filterType: 'lowpass',
        cutoff: 6025,
        resonance: 1.2,
        attack: 0.01,
        decay: 1.05,
        sustain: 0.20,
        release: 1.00,
        lfoRate: 0.5,
        lfoDepth: 0,
        vibrato: false,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'square',
        osc2Detune: 2,
        osc2Mix: 25
    },
    GUITAR: {
        waveform: 'sawtooth',
        filterType: 'lowpass',
        cutoff: 5235,
        resonance: 1.2,
        attack: 0.01,
        decay: 0.75,
        sustain: 0.15,
        release: 1.00,
        lfoRate: 0.5,
        lfoDepth: 0,
        vibrato: false,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'square',
        osc2Detune: 4,
        osc2Mix: 30
    },
    BASS: {
        waveform: 'sawtooth',
        filterType: 'lowpass',
        cutoff: 2628,
        resonance: 2.7,
        attack: 0.01,
        decay: 0.90,
        sustain: 0.70,
        release: 0.75,
        lfoRate: 0.5,
        lfoDepth: 0,
        vibrato: false,
        tremolo: false,
        octaveOffset: -12,
        osc2Waveform: 'square',
        osc2Detune: 0,
        osc2Mix: 50
    },
    ORGAN: {
        waveform: 'square',
        filterType: 'lowpass',
        cutoff: 4445,
        resonance: 0.8,
        attack: 0.01,
        decay: 0.05,
        sustain: 1.00,
        release: 0.75,
        lfoRate: 0.5,
        lfoDepth: 0,
        vibrato: false,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'sine',
        osc2Detune: 0,
        osc2Mix: 60
    },
    STRINGS: {
        waveform: 'sawtooth',
        filterType: 'lowpass',
        cutoff: 3500,
        resonance: 0.3,
        attack: 0.25,
        decay: 0.25,
        sustain: 0.85,
        release: 1.00,
        lfoRate: 5.0,
        lfoDepth: 25,
        vibrato: true,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'sawtooth',
        osc2Detune: 14,
        osc2Mix: 100
    },
    BRASS: {
        waveform: 'sawtooth',
        filterType: 'lowpass',
        cutoff: 5472,
        resonance: 1.5,
        attack: 0.12,
        decay: 0.50,
        sustain: 0.82,
        release: 0.90,
        lfoRate: 5.0,
        lfoDepth: 8,
        vibrato: true,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'sawtooth',
        osc2Detune: 6,
        osc2Mix: 70
    },
    PAD: {
        waveform: 'triangle',
        filterType: 'lowpass',
        cutoff: 3260,
        resonance: 0.5,
        attack: 1.20,
        decay: 0.70,
        sustain: 0.88,
        release: 3.50,
        lfoRate: 2.0,
        lfoDepth: 6,
        vibrato: true,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'triangle',
        osc2Detune: -10,
        osc2Mix: 100
    },
    LEAD: {
        waveform: 'sawtooth',
        filterType: 'lowpass',
        cutoff: 6262,
        resonance: 3.0,
        attack: 0.06,
        decay: 0.60,
        sustain: 0.78,
        release: 1.00,
        lfoRate: 5.5,
        lfoDepth: 12,
        vibrato: true,
        tremolo: false,
        octaveOffset: 0,
        osc2Waveform: 'square',
        osc2Detune: 7,
        osc2Mix: 50
    }
};

// Circle of Fifths order
const CIRCLE_OF_FIFTHS = [
    { name: 'C',  midi: 60 },
    { name: 'G',  midi: 67 },
    { name: 'D',  midi: 62 },
    { name: 'A',  midi: 69 },
    { name: 'E',  midi: 64 },
    { name: 'B',  midi: 71 },
    { name: 'F#', midi: 66 },
    { name: 'Db', midi: 61 },
    { name: 'Ab', midi: 68 },
    { name: 'Eb', midi: 63 },
    { name: 'Bb', midi: 70 },
    { name: 'F',  midi: 65 }
];

const CHROMATIC_SCALE = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

const MATRIX_ROWS = [
    { id: 'maj',  label: 'Major',          intervals: [0, 4, 7],    suffix: '',     btnClass: 'row-maj',  badgeStyle: 'bg-amber-200 text-amber-950 border-amber-300' },
    { id: 'min',  label: 'Minor',          intervals: [0, 3, 7],    suffix: 'm',    btnClass: 'row-min',  badgeStyle: 'bg-sky-200 text-sky-950 border-sky-300' },
    { id: '7',    label: 'Dominant 7th',   intervals: [0, 4, 7, 10],suffix: '7',    btnClass: 'row-7',    badgeStyle: 'bg-rose-200 text-rose-950 border-rose-300' },
    { id: 'maj7', label: 'Major 7th',      intervals: [0, 4, 7, 11],suffix: 'maj7', btnClass: 'row-maj7', badgeStyle: 'bg-emerald-200 text-emerald-950 border-emerald-300' },
    { id: 'm7',   label: 'Minor 7th',      intervals: [0, 3, 7, 10],suffix: 'm7',   btnClass: 'row-m7',   badgeStyle: 'bg-purple-200 text-purple-950 border-purple-300' },
    { id: 'dim',  label: 'Diminished',     intervals: [0, 3, 6],    suffix: 'dim',  btnClass: 'row-dim',  badgeStyle: 'bg-stone-200 text-stone-900 border-stone-300' },
    { id: 'dim7', label: 'Diminished 7th', intervals: [0, 3, 6, 9], suffix: 'dim7', btnClass: 'row-dim7', badgeStyle: 'bg-slate-200 text-slate-900 border-slate-300' }
];

const GENRES_DATA = {
    "Classical & Traditional": {
        "Circle Progression": "I - vi (I / IV) - ii (IV) - V (bVII)",
        "Simple Cadence": "I - IV (ii) - V (bVII) - I (vi)",
        "Pachelbel": "I - V (iii) - vi (I) - iii (V) - IV (ii) - I (vi) - IV (ii) - V (bVII)",
        "Diminished Cadence": "I - vii° (V) - I",
        "Romanesca": "bIII - bVII - i - V - bIII - bVII - i - V - i",
        "Andalusian Classical": "i - bVII (v) - bVI (iv) - V (bVII)"
    },
    "Jazz & Dixieland": {
        "Classic Jazz Cadence": "ii7 - V7 (bVII7) - Imaj7 (vi7 / iii7)",
        "Minor Jazz Cadence": "ii7 - V7 (bVII7) - i7 (bIIImaj7)",
        "Jazz Turnaround": "Imaj7 - vi7 (bIII7) - ii7 (IVmaj7) - V7 (bVII7)",
        "Dixieland Loop": "I - VI7 (bIII7) - II7 (bVI7) - V7 (bVII7)",
        "Rhythm Changes": "Imaj7 - VI7 (iii7) - ii7 (IVmaj7) - V7 (bVII7)",
        "Backdoor Progression": "IVmaj7 (ii7) - bVII7 (iv7) - Imaj7 (vi7)",
        "Tritone Substitution": "ii7 - bII7 (V7) - Imaj7 (vi7)",
        "Diminished Passing Chord": "Imaj7 - vii°7 (V7) - ii7 (IVmaj7) - V7 (bVII7)"
    },
    "Pop & Rock": {
        "Golden Pop": "I - V (bVII) - vi (I) - IV (ii)",
        "Golden Fifties": "I - vi (IV) - IV (ii) - V (bVII)",
        "Mixolydian Rock": "I - bVII (v) - IV (ii) - I (v)",
        "Andalusian Cadence": "vi - V (bVII) - IV (bVI) - III (V7)",
        "Rock Anthem": "I - bVII (V) - IV (ii) - I (vi)",
        "Descending Pop": "I - V (iii) - vi (IV) - IV (ii)"
    },
    "Country & Folk": {
        "Country Three-Chord": "I - IV (ii) - I (vi) - V (bVII)",
        "Twelve-Bar Country": "I7 - I7 (IV7) - IV7 (I7) - IV7 - I7 (vi7) - I7 - V7 (IV7) - IV7 (ii7) - I7 - V7 (bVII7)",
        "Country Waltz": "I - IV (vi) - I - V (IV) - I - IV (ii) - V (bVII) - I",
        "Country Ballad": "I - vi (IV) - IV (ii) - V (bVII)",
        "Bluegrass Breakdown": "I - IV (ii) - V (bVII) - I (vi)",
        "Folk Ballad": "I - V (vi) - IV (ii) - I (vi)"
    },
    "Blues": {
        "12-Bar Blues": "I7 - I7 (IV7) - I7 (vi7) - I7 (V7) - IV7 (ii7) - IV7 (V7) - I7 (vi7) - I7 (IV7) - V7 (bVII7) - IV7 (ii7) - I7 (vi7) - V7 (bVII7)",
        "Quick Change Blues": "I7 - IV7 (ii7) - I7 - I7 - IV7 (ii7) - IV7 - I7 (vi7) - I7 - V7 (bVII7) - IV7 (ii7) - I7 - V7 (bVII7)",
        "8-Bar Blues": "I7 - IV7 (ii7) - I7 - VI7 (IV7) - ii7 (IV7) - V7 (bVII7) - I7 (vi7) - V7",
        "16-Bar Blues": "I7 - I7 (IV7) - IV7 (ii7) - IV7 - I7 (vi7) - I7 - V7 (bVII7) - V7 - IV7 (ii7) - IV7 - I7 (vi7) - I7 - V7 (IV7) - IV7 - I7 - V7 (bVII7)",
        "Minor Blues": "i7 - i7 (iv7) - i7 - i7 - iv7 (bVI7) - iv7 - i7 (bVI7) - i7 - bVI7 (iv7) - V7 (bVII7) - i7 - V7 (bVII7)",
        "Jazz Blues": "I7 - IV7 (ii7) - I7 (vi7) - VI7 (IV7) - ii7 - V7 (bVII7) - I7 (vi7) - VI7 - ii7 (IV7) - V7 (bVII7) - I7 - V7 (bVII7)"
    },
    "Funk & Disco": {
        "Classic Funk": "i7 - IV7 (bVIImaj7) - i7 - IV7",
        "Disco Vamp": "ii7 - V7 (bVII7) - Imaj7 (vi7) - V7",
        "Funk Turnaround": "i7 - bVII7 (IV7) - bVI7 (ii7) - V7 (bVII7)",
        "Funk Minor Groove": "i7 - iv7 (bVI7) - bVII7 (bVImaj7) - bVI7",
        "Disco Four-Chord": "i7 - VI7 (bIII7) - iv7 (bVII7) - V7 (bVII7)",
        "Funk Dominant Groove": "I7 - IV7 (ii7) - I7 (vi7) - V7 (bVII7)"
    },
    "Heavy Metal & Hard Rock": {
        "Power Metal": "i - bVI (iv) - bVII (v) - i (v)",
        "Aeolian Metal": "i - bVII (iv) - bVI (ii7) - bVII (v)",
        "Phrygian Metal": "i - bII (vii) - i (v) - bII",
        "Metal Gallop": "i - bVII (v) - bVI (iv) - bVII (v)",
        "Doom Metal": "i - bVI (iv) - bVII (v) - i",
        "Heavy Rock": "i - bVII (iv) - IV (bVI) - i (v)"
    },
    "Gospel & Soul": {
        "Gospel Cascade": "I - I7 (v7) - IV (ii) - iv (bVII7)",
        "Soul Preacher": "I - vi7 (bIII7) - IVmaj7 (ii7) - V7 (bVII7)",
        "Church Cadence": "I - bVII (v) - IV (ii) - I (vi)",
        "Gospel Walkdown": "I - vi (IV) - IV (ii) - V (bVII)",
        "Soul Ballad": "Imaj7 - vi7 (IVmaj7) - IVmaj7 (ii7) - V7 (bVII7)",
        "Gospel Turnaround": "I - vi7 (IVmaj7) - ii7 (IV) - V7 (bVII7)"
    },
    "Latin & Salsa": {
        "Classic Montuno": "i - bVII (v) - bVI (iv) - V7 (bVII7)",
        "Salsa Clave": "ii7 - V7 (bVII7) - Imaj7 (vi7) - VI7 (bIII7)",
        "Latin Vamp": "i - iv (bVI) - bVII (bVImaj7) - III7 (V7)",
        "Bossa Nova": "Imaj7 - bII7 (V7) - Imaj7 (vi7)",
        "Samba Progression": "Imaj7 - VI7 (iii7) - ii7 (IVmaj7) - V7 (bVII7)",
        "Minor Latin Groove": "i7 - iv7 (bVImaj7) - bVII7 (bVI7) - bVImaj7 (iv7)"
    },
    "Other Styles": {
        "Reggae Groove": "I - IV (ii) - I (vi) - IV",
        "Neo-Soul": "IVmaj7 - III7 (bVII7) - vi7 (Imaj7) - v7 (I7)",
        "Dream Pop": "Imaj7 - V (iii) - vi7 (IVmaj7) - IVmaj7 (ii7)",
        "Ambient Progression": "Imaj7 - IVmaj7 (ii7) - vi7 (IV) - V (bVII)",
        "Modal Groove": "i7 - bVII (iv7) - IV (bVI) - i7 (v)",
        "Cinematic": "i - bVI (iv) - III (bVII) - bVII (v)"
    }
};

// Global State
const audio = new WebAudioEngine();
let selectedChordName = null;
let currentStrumNotes = calculateNotes(CIRCLE_OF_FIFTHS[0].midi, MATRIX_ROWS[0].intervals);

let smoothVoicingEnabled = false;
let previousVoicing = null;
let initialProgressionVoicing = null;

let activeProgressionSteps = [];
let currentProgressionStepIndex = -1;
let currentKeyRoot = null;

function calculateNotes(rootMidi, intervals) {
    const notes = [];
    for (let octave = -1; octave <= 2; octave++) {
        for (let interval of intervals) {
            notes.push(rootMidi + interval + (octave * 12));
        }
    }
    return notes.sort((a, b) => a - b);
}

function calculateSmoothVoicing(rootMidi, intervals, previousNotes, targetCount = 4) {
    const baseNotes = intervals
        .map(interval => rootMidi + interval)
        .sort((a, b) => a - b);

    if (!previousNotes) {
        const fullNotes = calculateNotes(rootMidi, intervals);
        return fullNotes.slice(0, targetCount);
    }

    const candidates = [];
    const voiceCount = baseNotes.length;

    for (let inversion = 0; inversion < voiceCount; inversion++) {
        const inversionNotes = [
            ...baseNotes.slice(inversion),
            ...baseNotes
                .slice(0, inversion)
                .map(note => note + 12)
        ];

        for (let shift = -36; shift <= 36; shift += 12) {
            const candidateBase = inversionNotes
                .map(note => note + shift)
                .sort((a, b) => a - b);

            let totalMovement = 0;
            let stationaryVoices = 0;

            for (let i = 0; i < Math.min(candidateBase.length, previousNotes.length); i++) {
                const movement = Math.abs(candidateBase[i] - previousNotes[i]);
                totalMovement += movement;
                if (movement === 0) stationaryVoices++;
            }

            const span = candidateBase[candidateBase.length - 1] - candidateBase[0];
            const bassMovement = Math.abs(candidateBase[0] - previousNotes[0]);

            candidates.push({
                notes: candidateBase,
                totalMovement,
                stationaryVoices,
                span,
                bassMovement
            });
        }
    }

    candidates.sort((a, b) => {
        if (a.totalMovement !== b.totalMovement) return a.totalMovement - b.totalMovement;
        if (a.stationaryVoices !== b.stationaryVoices) return b.stationaryVoices - a.stationaryVoices;
        if (a.span !== b.span) return a.span - b.span;
        return a.bassMovement - b.bassMovement;
    });

    const bestBase = candidates[0].notes;

    const extendedNotes = [...bestBase];
    let idx = 0;
    while (extendedNotes.length < targetCount) {
        extendedNotes.push(extendedNotes[idx] + 12);
        idx++;
    }

    return extendedNotes.sort((a, b) => a - b);
}

function updateSmoothVoicingUIState() {
    const genreSelect = document.getElementById('select-genre');
    const styleSelect = document.getElementById('select-style');
    const toggleSmooth = document.getElementById('toggle-smooth-voicing');
    const wrapperSmooth = document.getElementById('wrapper-smooth-voicing');

    const isValidSelection = genreSelect && styleSelect && genreSelect.value !== "" && styleSelect.value !== "";

    if (isValidSelection) {
        if (toggleSmooth) toggleSmooth.disabled = false;
        if (wrapperSmooth) {
            wrapperSmooth.classList.remove('opacity-50', 'pointer-events-none');
        }
    } else {
        if (toggleSmooth) {
            toggleSmooth.disabled = true;
            toggleSmooth.checked = false;
            smoothVoicingEnabled = false;
        }
        if (wrapperSmooth) {
            wrapperSmooth.classList.add('opacity-50', 'pointer-events-none');
        }
    }
}

function selectChord(rootObj, rowObj) {
    selectedChordName = `${rootObj.name}${rowObj.suffix}`;

    // Valutiamo lo step di progressione PRIMA per capire se questo accordo fa parte della sequenza
    const isProgressionStepValid = handleProgressionStep(selectedChordName, rootObj, rowObj);

    // Smooth Voicing si applica SOLO se l'opzione è attiva E l'accordo fa parte della progressione armonica
    if (smoothVoicingEnabled && isProgressionStepValid) {
        currentStrumNotes = calculateSmoothVoicing(
            rootObj.midi,
            rowObj.intervals,
            previousVoicing,
            4
        );
        previousVoicing = [...currentStrumNotes];
    } else {
        currentStrumNotes = calculateNotes(
            rootObj.midi,
            rowObj.intervals
        );
    }

    document.getElementById('lbl-active-chord').textContent = selectedChordName;

    const allBtns = document.querySelectorAll('.matrix-btn');
    allBtns.forEach(btn => {
        if (btn.dataset.chord === selectedChordName) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
}

const ROMAN_SEMITONES = {
    'i': 0, 'I': 0,
    'bII': 1, 'bii': 1,
    'ii': 2, 'II': 2,
    'bIII': 3, 'biii': 3,
    'iii': 4, 'III': 4,
    'iv': 5, 'IV': 5,
    'v': 7, 'V': 7, 'Vm': 7,
    'bVI': 8, 'bvi': 8,
    'vi': 9, 'VI': 9,
    'bVII': 10, 'bvii': 10,
    'vii': 11, 'VII': 11
};

function parseDegreeToChord(degreeStr, keyRootName) {
    let clean = degreeStr.trim();
    if (!clean) return null;

    const match = clean.match(/^(b)?(VII|VI|IV|III|II|V|I|vii|vi|iv|v|iii|ii|i)/);
    if (!match) return null;

    const hasFlat = !!match[1];
    const baseRoman = match[2];
    const rest = clean.slice(match[0].length).trim();

    const NATURAL_ROMAN_SEMITONES = {
        'I': 0,   'i': 0,
        'II': 2,  'ii': 2,
        'III': 4, 'iii': 4,
        'IV': 5,  'iv': 5,
        'V': 7,   'v': 7,
        'VI': 9,  'vi': 9,
        'VII': 11, 'vii': 11
    };

    if (NATURAL_ROMAN_SEMITONES[baseRoman] === undefined) return null;

    const keyIndex = CHROMATIC_SCALE.indexOf(keyRootName);
    if (keyIndex === -1) return null;

    const baseOffset = NATURAL_ROMAN_SEMITONES[baseRoman];
    const flatOffset = hasFlat ? -1 : 0;
    const targetSemitone = (keyIndex + baseOffset + flatOffset + 12) % 12;
    const targetRoot = CHROMATIC_SCALE[targetSemitone];

    const isMinor = baseRoman === baseRoman.toLowerCase() && baseRoman !== 'I';

    let chordQualitySuffix = '';

    if (rest === '°7' || rest === 'dim7') {
        chordQualitySuffix = 'dim7';
    } else if (rest === '°' || rest === 'dim') {
        chordQualitySuffix = 'dim';
    } else if (rest) {
        chordQualitySuffix = rest;
        if (isMinor && !chordQualitySuffix.startsWith('m') && !chordQualitySuffix.startsWith('dim')) {
            chordQualitySuffix = 'm' + chordQualitySuffix;
        }
    } else if (baseRoman === 'vii' && !hasFlat) {
        // Diatonic vii is the diminished leading-tone triad, not a minor chord
        chordQualitySuffix = 'dim';
    } else {
        chordQualitySuffix = isMinor ? 'm' : '';
    }

    return targetRoot + chordQualitySuffix;
}

function parseProgressionPattern(patternStr, keyRootName) {
    if (!patternStr) return [];

    const rawSteps = patternStr.split(' - ');
    const compiledSteps = [];

    rawSteps.forEach(stepText => {
        const parenMatch = stepText.match(/([^\(]+)(?:\(([^\)]+)\))?/);
        if (!parenMatch) return;

        const mainRaw = parenMatch[1].trim();
        const subRaw = parenMatch[2] ? parenMatch[2].trim() : null;

        const mainChord = parseDegreeToChord(mainRaw, keyRootName);
        const subChords = [];

        if (subRaw) {
            const subTokens = subRaw.split('/');
            subTokens.forEach(st => {
                const parsedSub = parseDegreeToChord(st.trim(), keyRootName);
                if (parsedSub) subChords.push(parsedSub);
            });
        }

        if (mainChord) {
            compiledSteps.push({
                main: mainChord,
                sub: subChords,
                mainDegree: mainRaw,
                subDegrees: subRaw ? subRaw.split('/').map(st => st.trim()) : []
            });
        }
    });

    return compiledSteps;
}

function deduceKeyFromFirstStep(patternStr, chordName, selectedRootName) {
    const rawSteps = patternStr.split(' - ');
    if (!rawSteps.length) return selectedRootName;

    const firstStepText = rawSteps[0];
    const parenMatch = firstStepText.match(/([^\(]+)(?:\(([^\)]+)\))?/);
    if (!parenMatch) return selectedRootName;

    const mainDegree = parenMatch[1].trim();
    const subDegrees = parenMatch[2]
        ? parenMatch[2].split('/').map(st => st.trim())
        : [];

    const selectedRootIndex = CHROMATIC_SCALE.indexOf(selectedRootName);
    if (selectedRootIndex === -1) return selectedRootName;

    const mainMatchToken = mainDegree.match(
        /^(b?(?:VII|VI|IV|III|II|V|I|vii|vi|iv|v|iii|ii|i))/
    );
    if (mainMatchToken && ROMAN_SEMITONES[mainMatchToken[0]] !== undefined) {
        const offset = ROMAN_SEMITONES[mainMatchToken[0]];
        const tonicIndex = (selectedRootIndex - offset + 12) % 12;
        const candidateKey = CHROMATIC_SCALE[tonicIndex];

        const parsedMain = parseDegreeToChord(mainDegree, candidateKey);

        if (parsedMain === chordName) {
            return candidateKey;
        }
    }

    for (const subDeg of subDegrees) {
        const subMatchToken = subDeg.match(
            /^(b?(?:VII|VI|IV|III|II|V|I|vii|vi|iv|v|iii|ii|i))/
        );

        if (subMatchToken && ROMAN_SEMITONES[subMatchToken[0]] !== undefined) {
            const offset = ROMAN_SEMITONES[subMatchToken[0]];
            const tonicIndex = (selectedRootIndex - offset + 12) % 12;
            const candidateKey = CHROMATIC_SCALE[tonicIndex];

            const parsedSub = parseDegreeToChord(subDeg, candidateKey);

            if (parsedSub === chordName) {
                return candidateKey;
            }
        }
    }

    return selectedRootName;
}

function handleProgressionStep(chordName, rootObj, rowObj) {
    const genreSelect = document.getElementById('select-genre');
    const styleSelect = document.getElementById('select-style');

    if (!genreSelect.value || !styleSelect.value) return false;

    const patternStr = GENRES_DATA[genreSelect.value][styleSelect.value];
    if (!patternStr) return false;

    // Se non siamo ancora partiti con la progressione
    if (currentProgressionStepIndex === -1) {
        const deducedKey = deduceKeyFromFirstStep(patternStr, chordName, rootObj.name);
        const candidateSteps = parseProgressionPattern(patternStr, deducedKey);
        if (!candidateSteps.length) return false;

        const step1 = candidateSteps[0];
        const isMainMatch = (chordName === step1.main);
        const isSubMatch = step1.sub.includes(chordName);

        if (!isMainMatch && !isSubMatch) {
            clearHighlights();
            return false;
        }

        currentKeyRoot = deducedKey;
        activeProgressionSteps = candidateSteps;
        currentProgressionStepIndex = 0;

        updateProgressionChordsDisplay();
        highlightNextStepOptions(1);
        return true;
    }

    // Se la progressione è già attiva, verifichiamo se l'accordo premuto è quello atteso al punto successivo
    const nextExpectedStepIndex = (currentProgressionStepIndex + 1) % activeProgressionSteps.length;
    const expectedStep = activeProgressionSteps[nextExpectedStepIndex];

    const isNextMain = (chordName === expectedStep.main);
    const isNextSub = expectedStep.sub.includes(chordName);

    if (isNextMain || isNextSub) {
        if (nextExpectedStepIndex === 0) {
            previousVoicing = initialProgressionVoicing ? [...initialProgressionVoicing] : null;
        }

        currentProgressionStepIndex = nextExpectedStepIndex;
        const nextStepIndexToHighlight = (currentProgressionStepIndex + 1) % activeProgressionSteps.length;
        highlightNextStepOptions(nextStepIndexToHighlight);
        return true;
    } else {
        // Se non è il passo successivo, verifichiamo se per caso è un riavvio su uno Step 1 con una nuova tonalità
        const newDeducedKey = deduceKeyFromFirstStep(patternStr, chordName, rootObj.name);
        const newCandidateSteps = parseProgressionPattern(patternStr, newDeducedKey);
        if (newCandidateSteps.length && (chordName === newCandidateSteps[0].main || newCandidateSteps[0].sub.includes(chordName))) {
            currentKeyRoot = newDeducedKey;
            activeProgressionSteps = newCandidateSteps;
            currentProgressionStepIndex = 0;

            updateProgressionChordsDisplay();
            highlightNextStepOptions(1);
            return true;
        } else {
            // Accordo "fuori pista" / variante non in sequenza:
            // La progressione non avanza e non si resetta, ma la funzione ritorna false
            return false;
        }
    }
}

function clearHighlights() {
    document.querySelectorAll('.matrix-btn').forEach(btn => {
        btn.classList.remove('highlight-main', 'highlight-sub');
    });
}

function highlightNextStepOptions(stepIndex) {
    clearHighlights();

    if (!activeProgressionSteps || !activeProgressionSteps[stepIndex]) return;

    const stepInfo = activeProgressionSteps[stepIndex];

    const mainBtn = document.querySelector(`.matrix-btn[data-chord="${stepInfo.main}"]`);
    if (mainBtn) mainBtn.classList.add('highlight-main');

    stepInfo.sub.forEach(subChord => {
        const subBtn = document.querySelector(`.matrix-btn[data-chord="${subChord}"]`);
        if (subBtn) subBtn.classList.add('highlight-sub');
    });
}

function updateProgressionChordsDisplay() {
    const chordsLabel = document.getElementById('lbl-progression-chords');
    if (!chordsLabel || !activeProgressionSteps.length) return;

    const formatted = activeProgressionSteps.map(s => {
        return s.sub.length ? `${s.main}(${s.sub.join('/')})` : s.main;
    }).join(' - ');

    chordsLabel.textContent = `Chords [${currentKeyRoot}]: ${formatted}`;
    chordsLabel.classList.remove('hidden');
}

function resetProgressionState() {
    currentProgressionStepIndex = -1;
    currentKeyRoot = null;
    activeProgressionSteps = [];
    initialProgressionVoicing = null;
    previousVoicing = null;
    clearHighlights();
    const chordsLabel = document.getElementById('lbl-progression-chords');
    if (chordsLabel) chordsLabel.classList.add('hidden');
}

function createMatrixUI() {
    const container = document.getElementById('matrix-grid');
    if (!container) return;
    container.innerHTML = '';

    const headerRowWrapper = document.createElement('div');
    headerRowWrapper.className = 'flex items-center gap-2 mb-1';

    const headerEmptyBox = document.createElement('div');
    headerEmptyBox.className = 'w-32 text-right shrink-0 pr-2';
    headerRowWrapper.appendChild(headerEmptyBox);

    const headerBtnGrid = document.createElement('div');
    headerBtnGrid.className = 'flex items-center gap-2';

    CIRCLE_OF_FIFTHS.forEach(root => {
        const headerBox = document.createElement('div');
        headerBox.className = 'w-[42px] h-[36px] flex items-center justify-center font-mono font-bold text-xs text-amber-950 bg-amber-100/80 border border-chassisDark rounded-lg shadow-inner';
        headerBox.textContent = root.name;
        headerBtnGrid.appendChild(headerBox);
    });

    headerRowWrapper.appendChild(headerBtnGrid);
    container.appendChild(headerRowWrapper);

    MATRIX_ROWS.forEach(row => {
        const rowWrapper = document.createElement('div');
        rowWrapper.className = 'flex items-center gap-2';

        const labelBox = document.createElement('div');
        labelBox.className = 'w-32 text-right shrink-0 pr-2';
        labelBox.innerHTML = `<span class="px-2 py-1 rounded-md text-[11px] font-bold border shadow-sm inline-block w-full ${row.badgeStyle}">${row.label}</span>`;
        rowWrapper.appendChild(labelBox);

        const btnGrid = document.createElement('div');
        btnGrid.className = 'flex items-center gap-2';

        CIRCLE_OF_FIFTHS.forEach(root => {
            const chordFullName = `${root.name}${row.suffix}`;
            const btn = document.createElement('button');
            
            btn.className = `matrix-btn ${row.btnClass}`;
            btn.dataset.chord = chordFullName;

            const led = document.createElement('span');
            led.className = 'btn-led';
            btn.appendChild(led);

            const handlePress = (e) => {
                e.preventDefault();
                if (audio.audioActive) {
                    audio.init();
                }
                selectChord(root, row);
                audio.strumChord(currentStrumNotes);
            };

            btn.addEventListener('pointerdown', handlePress);
            btnGrid.appendChild(btn);
        });

        rowWrapper.appendChild(btnGrid);
        container.appendChild(rowWrapper);
    });

    document.getElementById('lbl-active-chord').textContent = 'None';
}

function initGenresAndStylesUI() {
    const genreSelect = document.getElementById('select-genre');
    const styleSelect = document.getElementById('select-style');
    const progressionLabel = document.getElementById('lbl-progression');

    if (!genreSelect || !styleSelect || !progressionLabel) return;

    Object.keys(GENRES_DATA).forEach(genre => {
        const opt = document.createElement('option');
        opt.value = genre;
        opt.textContent = genre;
        genreSelect.appendChild(opt);
    });

    genreSelect.addEventListener('change', (e) => {
        const selectedGenre = e.target.value;
        resetProgressionState();

        styleSelect.innerHTML = '<option value="">-- Select Style --</option>';
        progressionLabel.textContent = 'Select a genre and style';

        if (selectedGenre && GENRES_DATA[selectedGenre]) {
            styleSelect.disabled = false;
            const stylesObj = GENRES_DATA[selectedGenre];
            
            Object.keys(stylesObj).forEach(styleName => {
                const opt = document.createElement('option');
                opt.value = styleName;
                opt.textContent = styleName;
                styleSelect.appendChild(opt);
            });
        } else {
            styleSelect.disabled = true;
            styleSelect.innerHTML = '<option value="">-- Select a Genre First --</option>';
            progressionLabel.textContent = 'Select a genre and style';
        }

        updateSmoothVoicingUIState();
    });

    styleSelect.addEventListener('change', (e) => {
        const selectedGenre = genreSelect.value;
        const selectedStyle = e.target.value;
        resetProgressionState();

        if (selectedGenre && selectedStyle && GENRES_DATA[selectedGenre][selectedStyle]) {
            progressionLabel.textContent = GENRES_DATA[selectedGenre][selectedStyle];
        } else {
            progressionLabel.textContent = 'Select a style';
        }

        updateSmoothVoicingUIState();
    });
}

// DOM Initialization
window.addEventListener('DOMContentLoaded', () => {
    createMatrixUI();
    initGenresAndStylesUI();

    const adsrRenderer = new AdsrCanvasRenderer(document.getElementById('adsr-canvas'));

    const audioToggle = document.getElementById('toggle-audio');
    const audioStateLbl = document.getElementById('lbl-audio-state');
    const powerLed = document.getElementById('power-led');
    
    // Performance Toggles
    const droneToggle = document.getElementById('toggle-drone');
    const strumToggle = document.getElementById('toggle-strum');
    const arpToggle = document.getElementById('toggle-arp');
    
    // Sliders Velocità separati
    const sliderStrumSpeed = document.getElementById('slider-strum-speed');
    const lblStrumSpeed = document.getElementById('lbl-strum-speed');
    const sliderArpSpeed = document.getElementById('slider-speed');
    const lblArpSpeed = document.getElementById('lbl-speed');

    const selectArpPattern = document.getElementById('select-arp-pattern');
    const selectArpOctaves = document.getElementById('select-arp-octaves');
    const selectArpRate = document.getElementById('select-arp-rate');

    const smoothVoicingToggle = document.getElementById('toggle-smooth-voicing');

    if (smoothVoicingToggle) {
        smoothVoicingToggle.checked = false;

        smoothVoicingToggle.addEventListener('change', (e) => {
            smoothVoicingEnabled = e.target.checked;
            previousVoicing = null;
            initialProgressionVoicing = null;
        });
    }

    updateSmoothVoicingUIState();

    droneToggle.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        if (enabled) {
            strumToggle.checked = false;
            arpToggle.checked = false;
        }
        audio.setDroneMode(enabled);
    });

    strumToggle.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        if (enabled) {
            droneToggle.checked = false;
            arpToggle.checked = false;
            audio.setDroneMode(false);
        }
        audio.setStrumMode(enabled);
    });

    arpToggle.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        if (enabled) {
            droneToggle.checked = false;
            strumToggle.checked = false;
            audio.setDroneMode(false);
        }
        audio.setArpMode(enabled);
    });

    if (sliderStrumSpeed) {
        sliderStrumSpeed.addEventListener('input', (e) => {
            const val = parseInt(e.target.value, 10);
            if (lblStrumSpeed) lblStrumSpeed.textContent = `${val} ms`;
            audio.setSpeedDelay(val);
        });
    }

    if (sliderArpSpeed) {
        sliderArpSpeed.addEventListener('input', (e) => {
            const val = parseInt(e.target.value, 10);
            if (lblArpSpeed) lblArpSpeed.textContent = `${val} ms`;
            audio.setArpSpeed(val);
        });
    }

    const updateArpSettings = () => {
        audio.setArpConfig(
            selectArpPattern ? selectArpPattern.value : 'up',
            selectArpOctaves ? selectArpOctaves.value : 1, // Predefinito 1 ottava
            selectArpRate ? selectArpRate.value : '4/4'
        );
    };

    if (selectArpPattern) selectArpPattern.addEventListener('change', updateArpSettings);
    if (selectArpOctaves) selectArpOctaves.addEventListener('change', updateArpSettings);
    if (selectArpRate) selectArpRate.addEventListener('change', updateArpSettings);

    // Initial Sync
    updateArpSettings();

    // Vertical ADSR Fader Elements
    const slAttack = document.getElementById('slider-attack');
    const slDecay = document.getElementById('slider-decay');
    const slSustain = document.getElementById('slider-sustain');
    const slRelease = document.getElementById('slider-release');

    const lblAttack = document.getElementById('lbl-attack');
    const lblDecay = document.getElementById('lbl-decay');
    const lblSustain = document.getElementById('lbl-sustain');
    const lblRelease = document.getElementById('lbl-release');

    function updateAdsr() {
        const a = parseFloat(slAttack.value);
        const d = parseFloat(slDecay.value);
        const s = parseFloat(slSustain.value);
        const r = parseFloat(slRelease.value);

        lblAttack.textContent = `${a.toFixed(2)}s`;
        lblDecay.textContent = `${d.toFixed(2)}s`;
        lblSustain.textContent = `${Math.round(s * 100)}%`;
        lblRelease.textContent = `${r.toFixed(2)}s`;

        audio.setAdsr(a, d, s, r);
        adsrRenderer.draw(a, d, s, r);
    }

    slAttack.addEventListener('input', updateAdsr);
    slDecay.addEventListener('input', updateAdsr);
    slSustain.addEventListener('input', updateAdsr);
    slRelease.addEventListener('input', updateAdsr);

    // Osc1 Waveform Radio Buttons
    document.querySelectorAll('input[name="waveform"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            audio.setWaveform(e.target.value);
        });
    });

    // Andrea's Osc2 Controls
    const sliderOsc2Detune = document.getElementById('slider-osc2-detune');
    const sliderOsc2Mix = document.getElementById('slider-osc2-mix');
    const valOsc2Detune = document.getElementById('val-osc2-detune');
    const lblOsc2DetuneHeader = document.getElementById('lbl-osc2-detune');
    const lblOsc2Mix = document.getElementById('lbl-osc2-mix');

    function updateOsc2() {
        const checkedRadio = document.querySelector('input[name="osc2-waveform"]:checked');
        const wave = checkedRadio ? checkedRadio.value : 'sawtooth';
        const detuneCents = parseInt(sliderOsc2Detune.value, 10);
        const mixPercent = parseInt(sliderOsc2Mix.value, 10);

        const detuneStr = detuneCents > 0 ? `+${detuneCents}` : `${detuneCents}`;
        valOsc2Detune.textContent = detuneStr;
        if (lblOsc2DetuneHeader) lblOsc2DetuneHeader.textContent = `${detuneStr} Cents`;
        lblOsc2Mix.textContent = `${mixPercent}%`;

        audio.setOsc2Parameters(wave, detuneCents, mixPercent / 100);
    }

    document.querySelectorAll('input[name="osc2-waveform"]').forEach(radio => radio.addEventListener('change', updateOsc2));
    if (sliderOsc2Detune) sliderOsc2Detune.addEventListener('input', updateOsc2);
    if (sliderOsc2Mix) sliderOsc2Mix.addEventListener('input', updateOsc2);

    // Filter & Octave Controls
    const sliderCutoff = document.getElementById('slider-cutoff');
    const sliderResonance = document.getElementById('slider-resonance');
    const sliderOctave = document.getElementById('slider-octave');
    const lblCutoff = document.getElementById('lbl-cutoff');
    const lblResonance = document.getElementById('lbl-resonance');
    const lblOctave = document.getElementById('lbl-octave');

    function updateFilters() {
        const checkedRadio = document.querySelector('input[name="filter-type"]:checked');
        const filterType = checkedRadio ? checkedRadio.value : 'lowpass';
        const cutoff = parseFloat(sliderCutoff.value);
        const resonance = parseFloat(sliderResonance.value);
        const octaveVal = sliderOctave ? parseInt(sliderOctave.value, 10) : 0;

        lblCutoff.textContent = `${cutoff} Hz`;
        lblResonance.textContent = resonance.toFixed(1);
        if (lblOctave) lblOctave.textContent = octaveVal > 0 ? `+${octaveVal}` : `${octaveVal}`;

        audio.setFilter(filterType, cutoff, resonance);
        audio.setOctaveOffset(octaveVal * 12);
    }

    document.querySelectorAll('input[name="filter-type"]').forEach(radio => radio.addEventListener('change', updateFilters));
    sliderCutoff.addEventListener('input', updateFilters);
    sliderResonance.addEventListener('input', updateFilters);
    if (sliderOctave) sliderOctave.addEventListener('input', updateFilters);

    // LFO Controls
    const sliderLfoRate = document.getElementById('slider-lfo-rate');
    const sliderLfoDepth = document.getElementById('slider-lfo-depth');
    const toggleVibrato = document.getElementById('toggle-vibrato');
    const toggleTremolo = document.getElementById('toggle-tremolo');
    const lblLfoRate = document.getElementById('lbl-lfo-rate');
    const lblLfoDepth = document.getElementById('lbl-lfo-depth');

    function updateLfo() {
        const rate = parseFloat(sliderLfoRate.value);
        const depth = parseFloat(sliderLfoDepth.value);
        const vibrato = toggleVibrato.checked;
        const tremolo = toggleTremolo.checked;

        lblLfoRate.textContent = `${rate.toFixed(1)} Hz`;
        lblLfoDepth.textContent = `${Math.round(depth)}%`;

        audio.setLfo(rate, depth, vibrato, tremolo);
    }

    sliderLfoRate.addEventListener('input', updateLfo);
    sliderLfoDepth.addEventListener('input', updateLfo);
    toggleVibrato.addEventListener('change', updateLfo);
    toggleTremolo.addEventListener('change', updateLfo);

    function loadPreset(presetKey) {
        const preset = SYNTH_PRESETS[presetKey];
        if (!preset) return;

        const waveRadio = document.querySelector(`input[name="waveform"][value="${preset.waveform}"]`);
        if (waveRadio) waveRadio.checked = true;
        audio.setWaveform(preset.waveform);

        const filterRadio = document.querySelector(`input[name="filter-type"][value="${preset.filterType}"]`);
        if (filterRadio) filterRadio.checked = true;
        sliderCutoff.value = preset.cutoff;
        sliderResonance.value = preset.resonance;
        
        const presetOctave = (preset.octaveOffset || 0) / 12;
        if (sliderOctave) sliderOctave.value = presetOctave;
        if (lblOctave) lblOctave.textContent = presetOctave > 0 ? `+${presetOctave}` : `${presetOctave}`;
        
        updateFilters();

        // Second oscillator: each preset defines its own waveform, detune and mix
        if (preset.osc2Waveform) {
            const osc2Radio = document.querySelector(`input[name="osc2-waveform"][value="${preset.osc2Waveform}"]`);
            if (osc2Radio) osc2Radio.checked = true;
            sliderOsc2Detune.value = preset.osc2Detune;
            sliderOsc2Mix.value = preset.osc2Mix;
            updateOsc2();
        }

        slAttack.value = preset.attack;
        slDecay.value = preset.decay;
        slSustain.value = preset.sustain;
        slRelease.value = preset.release;
        updateAdsr();

        sliderLfoRate.value = preset.lfoRate;
        sliderLfoDepth.value = preset.lfoDepth;
        toggleVibrato.checked = preset.vibrato;
        toggleTremolo.checked = preset.tremolo;
        updateLfo();

        const presetButtons = document.querySelectorAll('.preset-btn');
        presetButtons.forEach(btn => {
            if (btn.dataset.preset === presetKey) {
                btn.classList.add('active-preset');
            } else {
                btn.classList.remove('active-preset');
            }
        });
    }

    document.querySelectorAll('.preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const key = btn.dataset.preset;
            loadPreset(key);
        });
    });

    loadPreset('PIANO');
    updateOsc2();

    if (audioToggle) {
        audioToggle.checked = true;
        audio.setAudioState(true);
        if (audioStateLbl) audioStateLbl.textContent = "Audio ON";
        if (powerLed) {
            powerLed.classList.replace('bg-red-600', 'bg-emerald-500');
            powerLed.classList.replace('shadow-[0_0_8px_#dc2626]', 'shadow-[0_0_10px_#10b981]');
        }

        audioToggle.addEventListener('change', (e) => {
            const isEnabled = e.target.checked;
            audio.setAudioState(isEnabled);

            if (isEnabled) {
                if (audioStateLbl) audioStateLbl.textContent = "Audio ON";
                if (powerLed) {
                    powerLed.classList.replace('bg-red-600', 'bg-emerald-500');
                    powerLed.classList.replace('shadow-[0_0_8px_#dc2626]', 'shadow-[0_0_10px_#10b981]');
                }
            } else {
                if (audioStateLbl) audioStateLbl.textContent = "Audio OFF";
                if (powerLed) {
                    powerLed.classList.replace('bg-emerald-500', 'bg-red-600');
                    powerLed.classList.replace('shadow-[0_0_10px_#10b981]', 'shadow-[0_0_8px_#dc2626]');
                }
            }
        });
    }

    document.getElementById('slider-volume').addEventListener('input', (e) => {
        audio.setVolume(parseFloat(e.target.value));
        document.getElementById('lbl-volume').textContent = `${e.target.value}%`;
    });
});
