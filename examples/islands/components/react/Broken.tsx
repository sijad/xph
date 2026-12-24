function fail(): never {
	throw new Error('Broken on purpose');
}

const text: string = fail();

export default function Broken() {
	return <output>{text}</output>;
}
