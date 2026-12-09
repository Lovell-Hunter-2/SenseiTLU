let modelViewerPromise: Promise<void> | null = null;

/**
 * Dynamically imports @google/model-viewer only when a 3D mascot actually needs to render.
 * Prevents bundling Three.js / model-viewer (~700KB+) into the initial JS entry chunk.
 */
export function ensureModelViewerLoaded(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (typeof customElements !== 'undefined' && customElements.get('model-viewer')) {
    return Promise.resolve();
  }
  if (!modelViewerPromise) {
    modelViewerPromise = import('@google/model-viewer').then(() => {
      if (typeof customElements !== 'undefined') {
        const ModelViewerClass = customElements.get('model-viewer') as any;
        if (ModelViewerClass) {
          ModelViewerClass.minimumRenderScale = 1;
        }
      }
    });
  }
  return modelViewerPromise;
}
