// One delivery queue per job: live renders and the final response share it.
(root => {
  async function deliver(job, images, append) {
    job.renderedImageIds ??= new Set();
    const pending = job.renderedImageQueue ?? Promise.resolve();
    job.renderedImageQueue = pending.catch(() => {}).then(async () => {
      for (const output of Array.isArray(images) ? images : []) {
        if (!output?.id || !output.base64 || job.renderedImageIds.has(output.id)) continue;
        await append(output);
        job.renderedImageIds.add(output.id);
      }
    });
    return job.renderedImageQueue;
  }
  const active=(job,current)=>job===current&&!!job&&!job.stopping;
  // A view an agent captured to check its own work (render_artifacts.rs
  // purposes): it sits in the chat as a small thumbnail that opens on click,
  // not a full card. Renders the user asked for stay full size.
  const review=output=>output?.auxiliary_review===true||output?.capture?.auxiliary_review===true
    ||['inspection_preview','auxiliary_review'].includes(output?.purpose);
  const api = {deliver,active,review};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricRenderImages = api;
})(typeof window === 'undefined' ? globalThis : window);
