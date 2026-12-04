export class LeadCounter {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, {status: 405});

    const number = this.storage.transactionSync(() => {
      const last = this.storage.kv.get('last') ?? 0;
      if (!Number.isSafeInteger(last) || last < 0 || last >= Number.MAX_SAFE_INTEGER) {
        throw new Error('Invalid lead counter');
      }
      const next = last + 1;
      this.storage.kv.put('last', next);
      return next;
    });
    return Response.json({number});
  }
}
