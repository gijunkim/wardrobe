// A resumed worker reconciles outputs; it never silently repeats generation.
export async function reconcileInterrupted(jobs, { readResult, complete, fail, cleanup }) {
  for (const job of jobs.filter(x => x.status === 'running')) {
    try {
      const image = await readResult(job);
      await complete(job.id, image);
    } catch (error) {
      // A pending catalog write can outlast this worker pass. Keep the result
      // for the next pass to commit without repeating generation.
      if (error.code === 'CATALOG_BUSY') throw error;
      await fail(job.id);
    }
    await cleanup(job);
  }
}
