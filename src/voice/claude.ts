// Shared chat-message shape used across the voice + examine UI.
//
// Historically this module also held the Anthropic text-stream client
// (`streamClaude`). Voice now runs entirely over the Gemini Live API
// (see `conversation.ts`), so only the message type remains. The filename
// is kept so existing imports (`../voice/claude`) don't need to churn.

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
