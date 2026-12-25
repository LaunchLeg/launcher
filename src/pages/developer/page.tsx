import { navigate } from "wouter/use-browser-location";

const Developer = () => {
	if (!import.meta.env.DEV) navigate("/");

	return (
		<main className="flex flex-col items-center justify-center gap-2 min-h-screen font-body">
			<span className="text-fg-strong font-semibold text-xl">
				Development tools
			</span>
		</main>
	);
};

export default Developer;
