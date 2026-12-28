// Older cached portal builds import these names. Keep those builds usable
// while the current sign-in page loads without this module.
export async function staffStep() { return { mode: "ready" }; }
export function showStaffStep(_root, _auth, _step, options) { return options.retry(); }
