export { PilImage, fromBytes, newImage, openImage } from './image.js';
export {
  autocontrast,
  blendImages,
  boxBlur,
  darker,
  enhanceColor,
  enhanceContrast,
  invert,
  sharpenFilter,
} from './ops.js';
export { Resampling, resampleBuffer } from './resample.js';

export const ImageFilter = Object.freeze({
  SHARPEN: Object.freeze({ type: 'SHARPEN' }),
  BoxBlur: (radius) => Object.freeze({ type: 'BoxBlur', radius }),
});
