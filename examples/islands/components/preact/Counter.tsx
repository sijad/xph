import { useState } from 'preact/hooks';

export default function Counter({ count }: { count: number }) {
	const [n, set] = useState(count);
	return (
		<button className="rounded-md border px-3 py-1" onClick={() => set(n + 1)}>
			Preact {n}
		</button>
	);
}
