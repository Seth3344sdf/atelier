/** An image gets the hover button when it is rendered at least `minSize` CSS px on both sides and has a source. */
export function qualifies(img: { width: number; height: number; src: string }, minSize: number): boolean {
  return img.width >= minSize && img.height >= minSize && img.src.length > 0;
}
