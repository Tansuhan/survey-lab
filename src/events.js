// Notifications that modules send to whoever wires the app together. A module that only
// reports something (a message, a change worth saving) emits an event instead of holding a
// callback for each case. Requests that need an answer or an action (getMesh, onApply) stay
// as explicit options.
export const Events = Object.freeze({
  // A short message for the user (string).
  TOAST: 'toast',
  // The status bar text (string).
  STATUS: 'status',
  // Survey session records changed, e.g. the occlusal plane was saved.
  SESSION_CHANGED: 'session-changed',
  // Planner data changed: regions, search results or the applied candidate.
  PLANNER_CHANGED: 'planner-changed',
  // The planner redrew its controls; no case data changed.
  PLANNER_REFRESHED: 'planner-refreshed',
  // The direction search started (true) or stopped (false).
  SEARCH_BUSY: 'search-busy',
});

const KNOWN = new Set(Object.values(Events));

export class EventBus {
  constructor() {
    this.handlers = new Map();
  }

  // Returns a function that removes the handler.
  on(type, handler) {
    this.#check(type);
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(handler);
    return () => this.handlers.get(type).delete(handler);
  }

  emit(type, detail) {
    this.#check(type);
    for (const handler of [...(this.handlers.get(type) ?? [])]) handler(detail);
  }

  // An unknown name is a typo that would otherwise fail silently.
  #check(type) {
    if (!KNOWN.has(type)) throw new Error(`unknown event: ${type}`);
  }
}
