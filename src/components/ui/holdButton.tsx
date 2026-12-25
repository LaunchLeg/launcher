import { useEffect, useRef, useState } from "react";
import Button, { type ButtonProps } from "#components/ui/button.js";

// How long it has to be held; the fill takes as long (see below)
const HOLD_MS = 800;

interface HoldButtonProps extends Omit<ButtonProps, "onClick"> {
	/** Called once it was held long enough. */
	onHold: () => void;
}

/**
 * A button that acts only once it was held down, by pointer, Enter or Space,
 * for what a stray click should not do. It fills up meanwhile; letting go
 * early does nothing. Assistive technology, which can't hold, clicks it.
 */
const HoldButton = ({
	onHold,
	className = "",
	disabled,
	children,
	...props
}: HoldButtonProps) => {
	const [holding, setHolding] = useState(false);
	const onHoldRef = useRef(onHold);
	onHoldRef.current = onHold;

	useEffect(() => {
		if (!holding || disabled) return;
		const timer = setTimeout(() => {
			setHolding(false);
			onHoldRef.current();
		}, HOLD_MS);
		return () => clearTimeout(timer);
	}, [holding, disabled]);

	const release = () => setHolding(false);
	const isHoldKey = (key: string) => key === "Enter" || key === " ";

	return (
		<Button
			{...props}
			disabled={disabled}
			className={`relative overflow-hidden ${className}`}
			onPointerDown={(event) => {
				if (event.button === 0) setHolding(true);
			}}
			onPointerUp={release}
			onPointerLeave={release}
			onPointerCancel={release}
			onBlur={release}
			onKeyDown={(event) => {
				if (!isHoldKey(event.key)) return;
				// No click from the key: holding it is what counts
				event.preventDefault();
				if (!event.repeat) setHolding(true);
			}}
			onKeyUp={(event) => {
				if (!isHoldKey(event.key)) return;
				event.preventDefault();
				release();
			}}
			onClick={(event) => {
				// A pointer's click counts its presses; assistive technology's
				// has none
				if (event.detail === 0) onHoldRef.current();
			}}
		>
			<span
				aria-hidden="true"
				// How far it is, not decoration: it shows with reduced motion too
				data-shows-progress={holding || undefined}
				style={{ transitionDuration: holding ? `${HOLD_MS}ms` : "200ms" }}
				className={`absolute inset-0 origin-left bg-button-hold transition-transform ${holding ? "scale-x-100 ease-linear" : "scale-x-0 ease-out-quint"}`}
			/>
			<span className="relative inline-flex flex-row items-center gap-1.5 [&>svg]:size-5">
				{children}
			</span>
		</Button>
	);
};

export default HoldButton;
