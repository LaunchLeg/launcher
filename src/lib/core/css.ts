/**
 * An address as a CSS url(). Quoted: brackets, spaces and quotes in one
 * written as it is would make the browser drop the whole declaration.
 */
const cssUrl = (address: string): string =>
	`url("${address.replace(
		/["\\\n\r\f]/g,
		(char) => `\\${char.charCodeAt(0).toString(16)} `,
	)}")`;

export { cssUrl };
