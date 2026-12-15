// The shape of an Anthropic API key, shared by the server (lib/chat-model.ts refuses a malformed
// key) and the sidebar (which checks before saving one). Its own module so the browser does not
// import the model providers.
export const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{16,400}$/;
