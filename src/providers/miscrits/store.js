const { EpicStore } = require('../../storage/epicStore');
// Reuse the existing private encrypted session store, atomic publication and cross-process worker lock.
class MiscritsStore extends EpicStore {
  binding(state) { return 'miscrits:' + state.accountId + ':' + state.generation + ':' + state.version; }
  // Commit local observations together; upstream RPC observations are not atomic.
  publishRefresh(outcomes, generation, attempt, catalog) {
    this.publicDb.transaction(() => {
      if (catalog) this.putCatalog([catalog], attempt.finished);
      for (const [resource, outcome] of Object.entries(outcomes)) {
        if (outcome.error) this.fail(resource, generation, 'refresh-failed', attempt.finished, 0);
        else this.publish(resource, outcome.payload, generation, attempt.finished, 0);
      }
      this.publish('refresh', { refreshId: attempt.refreshId, startedAt: attempt.startedAt,
        finishedAt: new Date(attempt.finished).toISOString(), atomic: false }, generation, attempt.finished, 0);
    })();
  }
  readRefresh() {
    return this.publicDb.transaction(() => Object.fromEntries(
      ['core', 'collections', 'player-collections', 'refresh'].map(resource => [resource, this.get(resource)])))();
  }
  readArena() {
    return this.publicDb.transaction(() => ({
      daily: this.get('arena-daily'), weekly: this.get('arena-weekly'),
    }))();
  }
}
module.exports = { MiscritsStore };
