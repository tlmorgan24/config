// This session's transcript, as the classic hooks' `transcript_path` gives it
export type TranscriptPath = string

declare module 'claude-code' {
  interface PluginState {
    'copy-session': { transcriptPath: TranscriptPath }
  }
}
