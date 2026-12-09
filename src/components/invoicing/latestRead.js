/**
 * Only the answer to the latest read is used (system_3 #12320, rulings 1, 3
 * and 4 as the review's points 2 and 3 amend them).
 *
 * A dialog or a list that reads from the server keeps one of these per read.
 * Each read calls `start()` before it sends and gets back `current()`; after
 * its answer or its failure arrives it goes on only while `current()` is
 * true. A later `start()` (a newer read of the same thing, or of another
 * record) or a `cancel()` (the dialog closed, or a write whose own answer is
 * newer) makes every earlier read stale, so an answer for something no
 * longer on screen, and a late failure too, is dropped.
 *
 *   const current = this.receiptRead.start();
 *   try {
 *     const answer = await getSomething();
 *     if (!current()) return;
 *     ...use answer...
 *   } catch (err) {
 *     if (!current()) return;
 *     ...say the failure...
 *   }
 */
export function latestRead() {
  let seq = 0;
  return {
    start() {
      seq += 1;
      const mine = seq;
      return () => mine === seq;
    },
    cancel() {
      seq += 1;
    },
  };
}
