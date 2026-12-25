import { type ImgHTMLAttributes, useState } from "react";
import { smallPicture } from "#lib/library/pictures.js";

interface SmallImageProps
	extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> {
	src: string;
	alt: string;
	// Neither its small copy nor the picture itself loads
	onFail?: () => void;
}

/** A picture shown small: its small copy, or itself where there is none. */
const SmallImage = ({ src, alt, onFail, ...props }: SmallImageProps) => {
	// The picture whose small copy failed, so another one is tried again
	const [missing, setMissing] = useState<string>();
	const small = smallPicture(src);
	const large = small === src || missing === src;
	return (
		<img
			{...props}
			src={large ? src : small}
			alt={alt}
			onError={() => (large ? onFail?.() : setMissing(src))}
		/>
	);
};

export default SmallImage;
