import type { ReactElement, HTMLAttributes } from 'react';
import Link from 'next/link';

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  href?: undefined;
  interactive?: boolean;
  /** Draw the outline in the secondary accent at the border-2 emphasis
   *  weight: the "this one is yours" marker on the Plans page. */
  emphasis?: boolean;
}

interface CardLinkProps extends HTMLAttributes<HTMLAnchorElement> {
  href: string;
  interactive?: boolean;
  emphasis?: boolean;
}

type Props = CardProps | CardLinkProps;

/* Brand card: solid cream container, 8px corners, 1.5px teal outline. The
   emphasis variant swaps in a 2px secondary-accent outline (the "this one is
   yours" marker); the width and colour are chosen here so only one border
   utility is ever emitted. */
const base = 'rounded-md bg-[var(--color-surface)] p-4';
const border = 'border border-[var(--color-border)]';
const emphasisBorder = 'border-2 border-[var(--color-accent-2)]';
const interactive =
  'transition-[background-color,box-shadow] duration-150 hover:bg-[var(--color-surface-raised)] hover:shadow-[var(--shadow-md)] active:opacity-80';

export function Card({
  href,
  interactive: isInteractive,
  emphasis = false,
  className = '',
  children,
  ...rest
}: Props): ReactElement {
  const cls = [base, emphasis ? emphasisBorder : border, isInteractive ? interactive : '', className]
    .filter(Boolean)
    .join(' ');

  if (href !== undefined) {
    return (
      <Link href={href} className={cls} {...(rest as HTMLAttributes<HTMLAnchorElement>)}>
        {children}
      </Link>
    );
  }

  return (
    <div className={cls} {...(rest as HTMLAttributes<HTMLDivElement>)}>
      {children}
    </div>
  );
}

export default Card;
