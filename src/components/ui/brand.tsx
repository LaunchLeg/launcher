import type { ReactNode } from "react";
import BRAND from "#lib/core/brand.js";

interface BrandMarkProps {
	imgClassName?: string;
	labelClassName?: string;
	label?: ReactNode;
}

/**
 * The launcher's logo + wordmark (BRAND_LOGO, BRAND_NAME). The wordmark is a solid near-white
 * (no gradient fill) so it reads the same across every surface it appears on.
 */
const BrandMark = ({
	imgClassName = "size-10",
	labelClassName = "",
	label = BRAND.name,
}: BrandMarkProps) => (
	<div className="flex flex-row items-center gap-2">
		<img src={BRAND.logo} alt={BRAND.shortName} className={imgClassName} />
		<span className={`font-medium text-fg ${labelClassName}`}>{label}</span>
	</div>
);

export default BrandMark;
