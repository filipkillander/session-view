/* Hidden backend-only registration. The native UI lives in Hermes Desktop. */
(function registerBackend() {
  const registry = window.__HERMES_PLUGINS__
  if (!registry || typeof registry.register !== 'function') {
    // Rutten mounts via manifestet även om bryggan saknas i det här fönstret.
    // Att kasta här skulle fälla hela pluginets laddning för en yta som ändå
    // inte renderar något.
    console.warn('all-sessions: dashboard plugin registry unavailable; backend route only')
    return
  }
  registry.register('all-sessions', function BackendOnly() {
    return null
  })
})()
