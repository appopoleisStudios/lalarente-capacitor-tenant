/**
 * CT7-083 (emulator, build 18 gate, 5 Dec): a quick tap on a busy phone was
 * taken as a long press (React Native's 500 ms) and opened the maintenance
 * list's "Archive request?" prompt instead of the request. Buttons with a
 * long-press action now need 800 ms.
 */
import React from 'react';
import { Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { AnimatedButton } from '../AnimatedButton';

const mockPressableProps: Record<string, unknown>[] = [];
jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  // stand-in that records what AnimatedButton hands to Pressable
  const Pressable = (props: { children?: unknown }) => {
    mockPressableProps.push(props);
    return props.children;
  };
  return Object.setPrototypeOf({ Pressable }, RN);
});
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
}));

const delayOf = (ui: React.ReactElement) => {
  mockPressableProps.length = 0;
  render(ui);
  return mockPressableProps[mockPressableProps.length - 1].delayLongPress;
};

it('waits 800 ms by default when a long-press action is given', () => {
  expect(
    delayOf(
      <AnimatedButton onPress={jest.fn()} onLongPress={jest.fn()}>
        <Text>Card</Text>
      </AnimatedButton>
    )
  ).toBe(800);
});

it('a screen can choose its own threshold', () => {
  expect(
    delayOf(
      <AnimatedButton onLongPress={jest.fn()} delayLongPress={1200}>
        <Text>Card</Text>
      </AnimatedButton>
    )
  ).toBe(1200);
});

it('a plain button keeps the React Native default', () => {
  expect(
    delayOf(
      <AnimatedButton onPress={jest.fn()}>
        <Text>Button</Text>
      </AnimatedButton>
    )
  ).toBeUndefined();
});

it('a delay is ignored on a button without a long-press action', () => {
  expect(
    delayOf(
      <AnimatedButton onPress={jest.fn()} delayLongPress={1200}>
        <Text>Button</Text>
      </AnimatedButton>
    )
  ).toBeUndefined();
});
