declare module 'claude-code' {
  interface PluginState {
    'project-toolkit': { tick: number; tab: string; filter: string; applied: string }
  }
}
