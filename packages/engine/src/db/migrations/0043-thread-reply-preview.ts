import type { Migration } from '../migrations';

/** Migration v43: indexes for finding and reading one session's newest reply text. */
export const m0043ThreadReplyPreview: Migration = {
  version: 43,
  name: 'thread-reply-preview',
  up(db) {
    db.run(
      'CREATE INDEX idx_event_log_reply_text_newest ON event_log(thread_id, seq DESC) WHERE kind = \'text.range\'',
    );
    db.run(
      'CREATE INDEX idx_event_log_reply_pieces ON event_log(thread_id, turn_id, seq) WHERE kind = \'text.range\'',
    );
  },
  down(db) {
    db.run('DROP INDEX IF EXISTS idx_event_log_reply_pieces');
    db.run('DROP INDEX IF EXISTS idx_event_log_reply_text_newest');
  },
};
