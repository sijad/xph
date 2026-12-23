import { useState } from 'preact/hooks';

export default function Counter({ count }: { count: number }) {
	const [n, set] = useState(count);
	return <button onClick={() => set(n + 1)}>Preact {n}</button>;
}
