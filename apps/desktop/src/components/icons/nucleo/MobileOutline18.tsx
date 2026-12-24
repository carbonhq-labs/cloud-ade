import type { SVGProps } from "react";

export type MobileOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function MobileOutline18({
  strokeWidth = 1.5,
  ...props
}: MobileOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><path d="M10.5 2H7.5V2.75H10.5V2Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" data-color="color-2" fill="none"></path><path d="M12.25 1.75H5.75C4.6454 1.75 3.75 2.6454 3.75 3.75V14.25C3.75 15.3546 4.6454 16.25 5.75 16.25H12.25C13.3546 16.25 14.25 15.3546 14.25 14.25V3.75C14.25 2.6454 13.3546 1.75 12.25 1.75Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" fill="none"></path></svg>
  );
}
