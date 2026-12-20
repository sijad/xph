let visits = 0;

/** Stands in for a database or an API that a component reads. */
export async function countVisit(): Promise<number> {
  return ++visits;
}
