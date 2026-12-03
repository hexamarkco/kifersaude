import Tabs, { type TabItem, type TabsProps } from './Tabs';

export type SegmentedControlProps<T extends string> = Omit<TabsProps<T>, 'variant' | 'panelId' | 'selection'>;

/**
 * Canonical view/filter switcher. It shares the Tabs keyboard and geometry
 * foundation while keeping navigation tabs semantically distinct at call sites.
 */
export default function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  return <Tabs {...props} variant="pill" selection />;
}

export type { TabItem as SegmentedControlItem };
