import { useId, type SVGProps } from "react";

const FRONT = "M4.75 4.95H8.3C8.72 4.95 9.12 5.12 9.42 5.42L12.03 8.03C12.36 8.36 12.53 8.8 12.51 9.26L12.3 14.1C12.22 15.65 11 16.8 9.45 16.8H5C3.45 16.8 2.23 15.65 2.15 14.1L1.85 8C1.75 6.3 3.05 4.95 4.75 4.95Z";
const FOLD = "M7.7 6.1V8.5C7.7 9.16 8.24 9.7 8.9 9.7H11.3Z";
const BACK = "M7.75 1.2H13.2C14.95 1.2 16.2 2.5 16.1 4.2L15.75 10.4C15.67 11.9 14.5 13 13 13H7.9C6.4 13 5.2 11.9 5.1 10.4L4.85 4.2C4.75 2.5 6 1.2 7.75 1.2Z";
const FRONT_TILT = "rotate(-5 7.2 10.9)";
const BACK_TILT = "rotate(6 10.5 7.1)";

/// Two solid pages fanned apart, the front one with a folded corner. Drawn for
/// Spaces, on the same 18px grid as the Nucleo glyphs beside it in the rail.
export default function SpacesIcon(props: SVGProps<SVGSVGElement>) {
  const gap = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" fill="currentColor" aria-hidden {...props}>
      {/* The front page's outline cuts the back one, so the gap stays even at any tilt. */}
      <mask id={gap} maskUnits="userSpaceOnUse" x="0" y="0" width="18" height="18">
        <rect width="18" height="18" fill="white" />
        <path d={FRONT} transform={FRONT_TILT} fill="black" stroke="black" strokeWidth="2.3" />
      </mask>
      <g mask={`url(#${gap})`}>
        <path d={BACK} transform={BACK_TILT} />
      </g>
      <path fillRule="evenodd" d={FRONT + FOLD} transform={FRONT_TILT} />
    </svg>
  );
}
