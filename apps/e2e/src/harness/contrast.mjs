/** 在页面里求值：元素文字与它自己背景的对比度；颜色带透明度、算不准时返回 0。 */
export const contrast = element => {
  const style = getComputedStyle(element);
  const luminance = color => {
    const values = color.match(/[\d.]+/g).map(Number);
    if (values.length > 3 && values[3] !== 1) return null;
    const linear = values.slice(0, 3).map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const ink = luminance(style.color);
  const colors = style.backgroundImage.match(/rgba?\([^)]*\)/g) ?? [style.backgroundColor];
  return Math.min(
    ...colors.map(color => {
      const surface = luminance(color);
      if (ink === null || surface === null) return 0;
      return (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05);
    })
  );
};
