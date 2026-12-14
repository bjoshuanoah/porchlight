const HOME_INDEX = 3;
const SECURITY_INDEX = 4;

/** Hidden surfaces have no primary entry point for any role. */
export function visiblePrimaryEntries(primary, visibility = {}) {
  return primary
    .map((path, index) => ({ path, index }))
    .filter(({ index }) => index !== HOME_INDEX || visibility.home === true)
    .filter(({ index }) => index !== SECURITY_INDEX || visibility.security === true);
}
