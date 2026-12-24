/**
 * Grade posting through Assignment and Grade Services. Graded placements get a line item when the
 * instructor places them. Scores (out of 100):
 *   reading with a chapter that has a comprehension check: the best check score, as a percentage;
 *   reading without a check: 100 once the chapter is marked complete;
 *   vendor assessment: the best vendor-signed result, as a percentage.
 * A scorer result whose re-run gave a different result is left out (spec: Re-run check).
 * Only the final score joins the LMS's data; codes, lookup IDs and item-level results never do.
 */
export function createGrades({ db, lti, platforms, audit }) {
  const placements = db.prepare(`SELECT p.*, l.lineitem_url, l.score_maximum FROM placements p JOIN line_items l ON l.placement_id = p.id`);
  const resultsFor = db.prepare(`SELECT r.type, r.payload FROM results r JOIN enrollments e ON e.id = r.enrollment_id
    WHERE e.platform_id = ? AND e.context_id = ? AND e.subject = ? AND r.type IN ('chapter_complete', 'check_result', 'assessment_result')`);
  const subjects = db.prepare('SELECT DISTINCT subject FROM enrollments WHERE platform_id = ? AND context_id = ?');
  const last = db.prepare('SELECT score FROM grade_posts WHERE placement_id = ? AND subject = ?');
  const record = db.prepare(`INSERT INTO grade_posts (placement_id, subject, score, posted) VALUES (?, ?, ?, ?)
    ON CONFLICT(placement_id, subject) DO UPDATE SET score = excluded.score, posted = excluded.posted`);

  const best = (rs) => Math.round((Math.max(...rs.map((c) => c.score / c.max_score)) * 100) * 100) / 100;
  function scoreFor(p, all) {
    const rows = all.filter((r) => JSON.parse(r.payload).rerun !== 'mismatch');
    if (p.kind === 'assessment') {
      const rs = rows.map((r) => JSON.parse(r.payload)).filter((x) => x.type === 'assessment_result' && x.vendor_id === p.vendor && x.assessment_id === p.assessment && x.max_score > 0);
      return rs.length ? best(rs) : null;
    }
    if (p.kind !== 'reading') return null;
    const items = rows.map((r) => JSON.parse(r.payload)).filter((x) => x.book === p.book && (p.chapter == null || x.chapter === p.chapter));
    const checks = items.filter((x) => x.type === 'check_result' && x.max_score > 0);
    if (checks.length) return best(checks);
    if (p.chapter != null && items.some((x) => x.type === 'chapter_complete')) return 100;
    return null;
  }

  return {
    scoreFor,
    async postPending() {
      const stats = { posted: 0, unchanged: 0, failed: 0 };
      for (const p of await placements.all()) {
        const platform = platforms.find((x) => x.id === p.platform_id);
        if (!platform) continue;
        for (const { subject } of await subjects.all(p.platform_id, p.context_id)) {
          const pct = scoreFor(p, await resultsFor.all(p.platform_id, p.context_id, subject));
          if (pct == null) continue;
          const score = Math.round((pct / 100) * p.score_maximum * 100) / 100;
          if ((await last.get(p.id, subject))?.score === score) { stats.unchanged++; continue; }
          try {
            await lti.postScore(platform, p.lineitem_url, subject, score, p.score_maximum);
            await record.run(p.id, subject, score, new Date().toISOString());
            stats.posted++;
          } catch (e) {
            stats.failed++;
            await audit('system', 'grade_post_failed', { placement: p.id, reason: e.message });
          }
        }
      }
      return stats;
    },
  };
}
