/** Small UI helper for choosing a greeting from the user's local clock. */

/** Use the browser-local hour so the greeting follows the user's time zone. */
export function getGreeting(date: Date): string {
  const hour = date.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}
