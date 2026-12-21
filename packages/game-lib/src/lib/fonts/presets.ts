import { createFont, type ZylemFont } from './font';

/**
 * Regular faces take the label's fontColor. Color faces carry their own palette.
 * @public
 */
export interface FontPair {
  readonly display: ZylemFont;
  readonly text: ZylemFont;
  readonly displayColor: ZylemFont;
  readonly textColor: ZylemFont;
}

/** Slanted Orbit headings and proportional Comet labels. @public */
export const orbitFonts: FontPair = {
  display: createFont({ family: 'Zylem Orbit', src: new URL('./assets/ZylemOrbit.woff2', import.meta.url) }),
  text: createFont({ family: 'Zylem Comet', src: new URL('./assets/ZylemComet.woff2', import.meta.url) }),
  displayColor: createFont({ family: 'Zylem Orbit Color', src: new URL('./assets/ZylemOrbitColor.woff2', import.meta.url) }),
  textColor: createFont({ family: 'Zylem Comet Color', src: new URL('./assets/ZylemCometColor.woff2', import.meta.url) }),
};

/** Foundry stencil headings and monospaced Gauge labels. @public */
export const foundryFonts: FontPair = {
  display: createFont({ family: 'Zylem Foundry', src: new URL('./assets/ZylemFoundry.woff2', import.meta.url) }),
  text: createFont({ family: 'Zylem Gauge', src: new URL('./assets/ZylemGauge.woff2', import.meta.url) }),
  displayColor: createFont({ family: 'Zylem Foundry Color', src: new URL('./assets/ZylemFoundryColor.woff2', import.meta.url) }),
  textColor: createFont({ family: 'Zylem Gauge Color', src: new URL('./assets/ZylemGaugeColor.woff2', import.meta.url) }),
};

/** Mixed-case Breeze headings and proportional Pop labels. @public */
export const breezeFonts: FontPair = {
  display: createFont({ family: 'Zylem Breeze', src: new URL('./assets/ZylemBreeze.woff2', import.meta.url) }),
  text: createFont({ family: 'Zylem Pop', src: new URL('./assets/ZylemPop.woff2', import.meta.url) }),
  displayColor: createFont({ family: 'Zylem Breeze Color', src: new URL('./assets/ZylemBreezeColor.woff2', import.meta.url) }),
  textColor: createFont({ family: 'Zylem Pop Color', src: new URL('./assets/ZylemPopColor.woff2', import.meta.url) }),
};

/** The desktop theme uses the Breeze and Pop faces. @public */
export const desktopFonts = breezeFonts;
