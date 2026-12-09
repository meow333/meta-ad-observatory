import { createRequestHandler } from '../server.mjs';

// Vercel invokes this handler directly; no port listener is needed.
// Search history and downloads remain available in the browser.
export const createVercelHandler = (options = {}) => createRequestHandler({ persist: false, ...options });
export default createVercelHandler();
