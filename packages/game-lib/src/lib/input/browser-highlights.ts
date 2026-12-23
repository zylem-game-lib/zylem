/** Suppress native selection and tap feedback without intercepting pointer events. */
export function disableBrowserHighlights(element: HTMLElement): void {
	const { style } = element;
	style.userSelect = 'none';
	style.setProperty('-webkit-user-select', 'none');
	style.setProperty('-webkit-touch-callout', 'none');
	style.setProperty('-webkit-tap-highlight-color', 'transparent');
}
