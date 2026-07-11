// Conversation language for the AI patient (and the debrief report).
//
// The trainee picks a language they're comfortable in; the Gemini Live
// patient converses entirely in that language and the attending debrief is
// written in it too. There is NO interpretation/translation — the patient
// simply speaks the selected language.
//
// Kept in a standalone module (mirroring `clinic.ts`) so the store, the
// GP-room picker, the persona builder, and the voice/token path can all
// import from one place without a circular dependency.
//
// Every language below is confirmed supported by the Gemini Live API's
// native-audio conversation list. Indian coverage = the Gemini-supported
// languages of the Indian Constitution's 8th Schedule; plus English and a
// few widely-taught foreign languages. To add more, extend the four maps.

export type Language =
  // English + Indian languages (8th Schedule, Gemini-supported)
  | 'en'
  | 'hi' // Hindi
  | 'bn' // Bengali
  | 'mr' // Marathi
  | 'te' // Telugu
  | 'ta' // Tamil
  | 'gu' // Gujarati
  | 'ur' // Urdu
  | 'kn' // Kannada
  | 'or' // Odia
  | 'ml' // Malayalam
  | 'pa' // Punjabi
  | 'as' // Assamese
  | 'ne' // Nepali
  // Foreign
  | 'fr'
  | 'de'
  | 'es';

/** Display order for the selector: English, then Indian languages (roughly by
 *  number of speakers), then foreign languages. */
export const LANGUAGE_IDS: Language[] = [
  'en',
  'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'ur', 'kn', 'or', 'ml', 'pa', 'as', 'ne',
  'fr', 'de', 'es',
];

/** Selector labels — native script first, English name after. */
export const LANGUAGE_LABELS: Record<Language, string> = {
  en: 'English',
  hi: 'हिन्दी · Hindi',
  bn: 'বাংলা · Bengali',
  mr: 'मराठी · Marathi',
  te: 'తెలుగు · Telugu',
  ta: 'தமிழ் · Tamil',
  gu: 'ગુજરાતી · Gujarati',
  ur: 'اردو · Urdu',
  kn: 'ಕನ್ನಡ · Kannada',
  or: 'ଓଡ଼ିଆ · Odia',
  ml: 'മലയാളം · Malayalam',
  pa: 'ਪੰਜਾਬੀ · Punjabi',
  as: 'অসমীয়া · Assamese',
  ne: 'नेपाली · Nepali',
  fr: 'Français · French',
  de: 'Deutsch · German',
  es: 'Español · Spanish',
};

/** Flag emoji for the selector chips. */
export const LANGUAGE_ICON: Record<Language, string> = {
  en: '🇬🇧',
  hi: '🇮🇳', bn: '🇮🇳', mr: '🇮🇳', te: '🇮🇳', ta: '🇮🇳', gu: '🇮🇳',
  ur: '🇮🇳', kn: '🇮🇳', or: '🇮🇳', ml: '🇮🇳', pa: '🇮🇳', as: '🇮🇳',
  ne: '🇳🇵',
  fr: '🇫🇷', de: '🇩🇪', es: '🇪🇸',
};

/** Plain English name of the language — injected into the patient persona and
 *  the grading prompt (e.g. "Speak ONLY in Tamil."). Native-audio Gemini
 *  models have no `language_code` flag, so this directive is what actually
 *  locks the spoken language. Keep in sync with LANGUAGE_ENGLISH_NAME in
 *  backend/server.py (used for the debrief report language). */
export const LANGUAGE_ENGLISH_NAME: Record<Language, string> = {
  en: 'English',
  hi: 'Hindi',
  bn: 'Bengali',
  mr: 'Marathi',
  te: 'Telugu',
  ta: 'Tamil',
  gu: 'Gujarati',
  ur: 'Urdu',
  kn: 'Kannada',
  or: 'Odia',
  ml: 'Malayalam',
  pa: 'Punjabi',
  as: 'Assamese',
  ne: 'Nepali',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
};

/** BCP-47 regional codes — used only by the half-cascade hard-lock fallback
 *  (`gemini-live-2.5-flash` + `speech_config.language_code`) if a language's
 *  native-audio output ever drifts. */
export const LANGUAGE_BCP47: Record<Language, string> = {
  en: 'en-US',
  hi: 'hi-IN',
  bn: 'bn-IN',
  mr: 'mr-IN',
  te: 'te-IN',
  ta: 'ta-IN',
  gu: 'gu-IN',
  ur: 'ur-IN',
  kn: 'kn-IN',
  or: 'or-IN',
  ml: 'ml-IN',
  pa: 'pa-IN',
  as: 'as-IN',
  ne: 'ne-NP',
  fr: 'fr-FR',
  de: 'de-DE',
  es: 'es-ES',
};

export const DEFAULT_LANGUAGE: Language = 'en';
