/**
 * Hands-free Web Speech API voice synthesis for Ambulance Driver cabin alerts.
 * Ensures critical reroutes and arrival notifications are heard without looking away from the road.
 */

let voiceEnabled = true;

export function setVoiceEnabled(enabled) {
  voiceEnabled = Boolean(enabled);
  if (!voiceEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function isVoiceEnabled() {
  return voiceEnabled;
}

export function speakAlert(text, priority = 'normal') {
  if (!voiceEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    if (priority === 'high') {
      window.speechSynthesis.cancel();
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-IN';
    utter.rate = priority === 'high' ? 1.05 : 1.0;
    utter.pitch = priority === 'high' ? 1.1 : 1.0;
    window.speechSynthesis.speak(utter);
  } catch {
    // Ignore speech synthesis errors on unsupported headless browsers
  }
}
