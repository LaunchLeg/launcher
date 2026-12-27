/** Whether a version is a nightly build's (scripts/nightly.mjs). */
const isNightly = (version: string) => version.includes("-nightly.");

export { isNightly };
