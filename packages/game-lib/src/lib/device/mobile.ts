export interface ViewportSize {
	width: number;
	height: number;
}

export type DeviceProfile = 'auto' | 'desktop' | 'mobile';

export interface MobileProfileRuntime {
	deviceProfile?: DeviceProfile;
	viewportSize?: ViewportSize;
}

export interface MobileDetectionOptions {
	viewportSize?: ViewportSize;
	allowViewportOnly?: boolean;
}

export function isMobile(options: MobileDetectionOptions = {}) {
	if (typeof window === 'undefined' || typeof navigator === 'undefined') {
		return false;
	}

	const userAgent = navigator.userAgent;
	const isMobileAgent = /android/i.test(userAgent) || /iPad|iPhone|iPod/.test(userAgent);
	const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
	const isCoarsePointer = typeof window.matchMedia === 'function'
		? window.matchMedia('(pointer: coarse)').matches
		: false;
	const viewportWidth = options.viewportSize?.width ?? window.innerWidth ?? 0;
	const viewportHeight = options.viewportSize?.height ?? window.innerHeight ?? 0;
	const largestViewportEdge = Math.max(viewportWidth, viewportHeight);
	const isSmallViewport = largestViewportEdge === 0 || largestViewportEdge <= 1024;

	if (options.allowViewportOnly && options.viewportSize) {
		return isSmallViewport;
	}

	// Touch-primary devices (phones and modern tablets like iPadOS where the UA
	// reports Macintosh and the viewport can exceed 1024px) have both touch input
	// and a coarse primary pointer, unlike fine-pointer touchscreen laptops.
	const isTouchPrimary = isTouch && isCoarsePointer;

	return isMobileAgent || isTouchPrimary || ((isTouch || isCoarsePointer) && isSmallViewport);
}
