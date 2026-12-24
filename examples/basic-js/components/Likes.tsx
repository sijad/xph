import { useState } from 'react';

/** An island: it renders in the browser, with the data in `publicClientData` as its props. */
export default function Likes({ count }: { count: number }) {
	const [likes, setLikes] = useState(count);
	return <button onClick={() => setLikes(likes + 1)}>{likes} likes</button>;
}
