// Whether the Custom API model can see images (dev.rs check_custom_api_images, vision.rs):
// the Config label, and the confirm prompts before a text-only model gets image work.
// Plain functions, so Node tests can load them.
(root => {
  // Roles whose work depends on images, and what each one looks at.
  const IMAGE_ROLES = {
    critic: 'reviews renders',
    texture: 'reads references and texture images',
    sculptor: 'builds from references',
    coordinator: 'reads attached images',
  };

  const textOnly = check => check?.status === 'unsupported';

  function label(check) {
    switch (check?.status) {
      case 'supported': return 'Images: supported ✓';
      case 'unsupported': return "Images: not supported — this model can't see references or review renders. Pick a vision-capable model.";
      case 'unknown': return 'Images: unknown · the check could not finish' + (check.detail ? ' (' + check.detail + ')' : '') + '. Images are still sent.';
      case 'checking': return 'Images: checking…';
      default: return 'Images: not checked yet';
    }
  }

  // Enabled agents whose role depends on images, from the agents_list view.
  function imageAgents(view) {
    const agents = Array.isArray(view?.agents) ? view.agents : [];
    return agents
      .filter(agent => agent.enabled && !agent.hidden && IMAGE_ROLES[agent.role])
      .map(agent => ({id: agent.id, role: agent.role, why: IMAGE_ROLES[agent.role]}));
  }

  const plural = (count, one, many) => count === 1 ? one : many;

  // Choosing the Custom API, or keeping it, with a text-only model: the image roles it would get.
  function backendWarning(check, view) {
    if (!textOnly(check)) return null;
    const affected = imageAgents(view);
    const roles = affected.length
      ? affected.map(agent => '@' + agent.id + ' ' + agent.why).join('; ') + '.'
      : 'Fabric\'s agents use reference images and review renders.';
    return {
      heading: "Use a model that can't see images?",
      detail: (check.model ? check.model + ' ' : 'This model ') + "can't see images. " + roles +
        ' Their image steps are skipped and the critic reviews by text only. Pick a vision-capable model for better results.',
      label: 'Use anyway',
    };
  }

  // Giving an agent an image role while the Custom API model is text-only.
  function roleWarning(check, role) {
    if (!textOnly(check) || !IMAGE_ROLES[role]) return null;
    return {
      heading: "This agent's model can't see images",
      detail: 'The ' + role + ' role ' + IMAGE_ROLES[role] + ', but the Custom API model' +
        (check.model ? ' (' + check.model + ')' : '') + " can't see images. Its image steps will be skipped. Save anyway, or pick a vision-capable model in Config.",
      label: 'Save anyway',
    };
  }

  // Sending attached images to a text-only model.
  function attachmentWarning(check, images) {
    if (!textOnly(check) || !images) return null;
    return {
      heading: 'Send images to a text-only model?',
      detail: 'The Custom API model' + (check.model ? ' (' + check.model + ')' : '') + " can't see images, so the " +
        plural(images, 'attached image', images + ' attached images') + " won't reach the agents. Send the message anyway, or pick a vision-capable model in Config.",
      label: 'Send anyway',
    };
  }

  const api = {IMAGE_ROLES, textOnly, label, imageAgents, backendWarning, roleWarning, attachmentWarning};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricVision = api;
})(typeof window === 'undefined' ? globalThis : window);
