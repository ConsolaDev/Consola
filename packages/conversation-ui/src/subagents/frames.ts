/** Runs `then` once `count` frames have been drawn; answers the way to call it off. */
export function afterFrames(count: number, then: () => void): () => void {
  let left = count;
  const step = () => {
    left -= 1;
    if (left === 0) then();
    else frame = requestAnimationFrame(step);
  };
  let frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
