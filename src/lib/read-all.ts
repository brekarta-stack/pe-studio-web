/**
 * 줄을 끝까지 나눠 읽기.
 *
 * PostgREST 는 한 번에 주는 줄 수에 서버 한도가 있다(Supabase 기본 1,000). `.limit(50000)` 처럼 더 크게 적어도
 * 오류 없이 앞부분만 온다 — 그 위에서 센 숫자는 조용히 작아진다. 그래서 전체 줄 수를 함께 받아 다 왔는지 확인한다.
 */
const PAGE = 1000;
/** 한꺼번에 보내는 요청 수 */
const PARALLEL = 6;

type DbError = { message: string; code?: string };
type Page<T> = PromiseLike<{ data: T[] | null; error: DbError | null; count: number | null }>;

/**
 * page 는 순서가 고정된 조회여야 한다(고유한 열까지 order). 새 줄이 끝에 붙는 순서로 읽어야 도중에 저장된 줄이 경계를 밀지 않는다.
 * 나중에 바뀌는 칸은 조회 조건에 넣지 않는다 — 읽는 사이 옛 줄이 끼어든다.
 * count 는 첫 조회에만 "exact" 로 온다 — select 에 그대로 넘긴다.
 * 한 쪽이라도 못 읽거나 줄 수가 모자라면 던진다. 일부만 읽은 결과를 돌려주지 않는다.
 */
export async function readAll<T>(page: (from: number, to: number, count?: "exact") => Page<T>): Promise<T[]> {
  const read = async (from: number, size: number, count?: "exact") => {
    const res = await page(from, from + size - 1, count);
    if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
    return { rows: res.data ?? [], total: res.count };
  };

  const { rows, total } = await read(0, PAGE, "exact");
  if (total === null) throw new Error("전체 줄 수를 받지 못했습니다");
  // 서버 한도가 PAGE 보다 작을 수 있다 — 실제로 받은 만큼씩 이어 읽는다
  const step = rows.length;
  const starts: number[] = [];
  if (step > 0) for (let from = step; from < total; from += step) starts.push(from);
  for (let i = 0; i < starts.length; i += PARALLEL) {
    const pages = await Promise.all(starts.slice(i, i + PARALLEL).map((from) => read(from, step)));
    for (const p of pages) rows.push(...p.rows);
  }
  if (rows.length < total) throw new Error(`${total}줄 중 ${rows.length}줄만 읽었습니다`);
  return rows;
}
