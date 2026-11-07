/**
 * THE PUBLIC SITE'S ROUTES, in one module.
 *
 * WHY THIS EXISTS. Two surfaces now render the shop-window navigation: the light marketing
 * `Header` and the sign-in page's obsidian header. They do not share LABELS (each surface has its
 * own voice), but they must not share the ability to disagree about where a label LEADS — a
 * renamed route would otherwise be fixed in one header and left broken in the other, which is
 * exactly the class of defect that produced the flat `href="#"` links this redesign replaces.
 */
export const SITE_ROUTES = {
  home: '/',
  product: '/product',
  aiPlatform: '/ai-platform',
  aiAgents: '/ai-agents',
  architecture: '/architecture',
  integrations: '/integrations',
  resources: '/resources',
  pricing: '/pricing',
  roi: '/roi',
  blog: '/blog',
  about: '/about',
  contact: '/contact',
  requestDemo: '/request-demo',
  login: '/login',
  forgotPassword: '/forgot-password',
  register: '/register',
} as const;
