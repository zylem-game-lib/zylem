/**
 * Plays a ping-pong beep sound effect.
 * Volume ranges from 0 (silent) to 1 (full level).
 */
export function pingPongBeep(frequency: number = 440, duration: number = 0.1, volume = 1) {
	if (!(volume > 0)) return;
	const level = Math.min(volume, 1);
	const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
	const oscillator = audioCtx.createOscillator();
	const gain = audioCtx.createGain();

	oscillator.type = 'square';
	oscillator.frequency.value = frequency;

	gain.gain.setValueAtTime(0.05 * level, audioCtx.currentTime);
	gain.gain.exponentialRampToValueAtTime(0.001 * level, audioCtx.currentTime + duration);

	oscillator.connect(gain);
	gain.connect(audioCtx.destination);

	oscillator.onended = () => { void audioCtx.close(); };
	oscillator.start();
	oscillator.stop(audioCtx.currentTime + duration);
}
