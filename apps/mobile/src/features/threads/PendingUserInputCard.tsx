import { Button } from "../../components/ui/Button";
import { QuestionAttachments } from "./QuestionAttachments";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  markdownProseDirection,
  textDirection,
  type TextDirection,
} from "@t3tools/shared/textDirection";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages, plural, part } from "gt-react-native";
import { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListSection } from "../../components/ui/ListSection";
import { cn } from "../../lib/cn";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  openQuestionLink,
  questionStepClass,
  questionStepperActionSize,
  questionStopControl,
} from "./pendingUserInputCard.logic";
import { appAtomRegistry } from "../../state/atom-registry";
import { useLiveThreadLinkLabels } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import {
  activeUserInputStepIndex,
  isPendingUserInputOptionSelected,
  moveToUserInputStep,
  pendingUserInputHeaderCardLabel,
  pendingUserInputGroupLabel,
  pendingUserInputSendHints,
  pendingUserInputSendLabel,
  pendingUserInputStepLabel,
  pendingUserInputStepStatus,
  questionPlainText,
  type PendingUserInputDraftsByCard,
  type PendingUserInputNavigation,
  type PendingUserInputResponsePlan,
  type PendingUserInputStep,
} from "@t3tools/client-runtime/state/pending-user-input";

export interface PendingUserInputCardModel {
  readonly steps: ReadonlyArray<PendingUserInputStep>;
  readonly draftsByCard: PendingUserInputDraftsByCard;
  readonly responsePlan: PendingUserInputResponsePlan;
  readonly isResponding: boolean;
}

export interface PendingUserInputCardProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly canOperateThread: boolean;
  readonly userInput: PendingUserInputCardModel;
  readonly maxHeight: DerivedValue<number>;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onStopThread?: (() => void) | undefined;
  readonly cardProgress: SharedValue<number>;
  readonly cardCoverage: SharedValue<number>;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly onSelectOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => boolean;
  readonly onChangeCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmit: () => Promise<unknown>;
  readonly onDismiss: (requestId?: RuntimeRequestId) => Promise<unknown>;
}

function proseDirectionStyle(text: string, setDirection: TextDirection | undefined) {
  const direction = textDirection(text);
  return {
    ...(direction ? { direction, writingDirection: direction } : null),
    textAlign: (direction === "rtl") === (setDirection === "rtl") ? "left" : "right",
  } as const;
}

function QuestionText(props: {
  readonly markdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly setDirection: TextDirection | undefined;
  readonly preserveSoftBreaks?: boolean;
}) {
  const styles = useMarkdownPreviewStyles();
  const markdown = useLiveThreadLinkLabels(props.markdown, props.environmentId);
  const navigation = useNavigation();
  const openPullRequest = useOpenPullRequest();
  return (
    <SelectableMarkdownText
      markdown={markdown}
      textStyle={styles.nativeTextStyle}
      writingDirection={markdownProseDirection(markdown)}
      // Android's renderer aligns relative to each paragraph's direction.
      textAlign={
        Platform.OS === "android" ? undefined : props.setDirection === "rtl" ? "right" : "left"
      }
      onLinkPress={(href) =>
        openQuestionLink(href, {
          ...props,
          homeDirectory: appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))
            ?.homeDirectory,
          navigate: (route, params) => navigation.navigate(route, params),
          openPullRequest,
        })
      }
      preserveSoftBreaks={props.preserveSoftBreaks}
    />
  );
}

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const m = useMessages();
  const { steps, draftsByCard, responsePlan, isResponding } = props.userInput;
  const [navigation, setNavigation] = useState<PendingUserInputNavigation>({});
  const [showOverview, setShowOverview] = useState(false);
  const questionIndex = activeUserInputStepIndex(steps, navigation);
  const activeStep = steps[questionIndex];
  const prompt = activeStep?.card;
  const questionCount = steps.length;
  const multipleQuestions = questionCount > 1;
  const multipleCards = steps.some((step) => step.card !== prompt);
  const canDismissAll = multipleCards && steps.every((step) => step.card.dismissible);
  const overview = multipleQuestions && showOverview;
  const canRespond = prompt?.responseCapability !== "not_resumable";
  const count = questionCount;
  const responseDisabled = !canRespond || isResponding;
  const jump = (index: number) => {
    setNavigation((current) => moveToUserInputStep(current, steps, draftsByCard, index));
    setShowOverview(false);
  };
  const setDirection = markdownProseDirection(
    prompt?.questions
      .flatMap((question) => [
        question.header,
        question.question,
        ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
      ])
      .join(" ") ?? "",
  );

  const { cardCoverage, cardProgress, maxHeight } = props;
  const barHeightRef = useRef(0);
  const cardHeightRef = useRef(0);
  const cardHeight = useSharedValue(0);
  const notifyCoverage = () => {
    // The card resizes with the keyboard every frame, so easing each sample would leave the
    // feed inset and floating controls trailing it.
    cardCoverage.set(Math.max(0, cardHeightRef.current - barHeightRef.current));
  };
  const handleBarLayout = (event: LayoutChangeEvent) => {
    barHeightRef.current = event.nativeEvent.layout.height;
    notifyCoverage();
  };
  const handleCardLayout = (event: LayoutChangeEvent) => {
    cardHeightRef.current = event.nativeEvent.layout.height;
    cardHeight.set(event.nativeEvent.layout.height);
    notifyCoverage();
  };
  const cardAnimatedStyle = useAnimatedStyle(() => {
    const progress = cardProgress.value;
    const travel = Platform.OS === "android" ? cardCoverage.value : cardHeight.value;
    return {
      maxHeight: maxHeight.value,
      opacity:
        Platform.OS === "android"
          ? Math.min(1, (progress * cardHeight.value) / Math.max(1, cardHeight.value - travel))
          : 1,
      transform: [{ translateY: (1 - progress) * travel }],
    };
  });
  // Android hit-tests inside the parent; its height is also the space the card takes below the feed.
  const androidBoundsStyle = useAnimatedStyle(() => ({
    paddingTop: cardCoverage.value * cardProgress.value,
  }));
  const overlayHeightStyle = useAnimatedStyle(() => ({ height: maxHeight.value }));

  if (!activeStep || !prompt) return null;
  const { question } = activeStep;
  const headerCardLabel = pendingUserInputHeaderCardLabel(activeStep, multipleCards, m);
  const draft = draftsByCard.get(prompt.requestId)?.[question.id];
  const status = multipleQuestions
    ? steps.map((step) => pendingUserInputStepStatus(step, draftsByCard, navigation, m))
    : [];
  const markdownProps = {
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: props.workspaceRoot,
    setDirection,
    preserveSoftBreaks: true,
  };
  const submitEnabled = responsePlan.ready.length > 0 && !isResponding && props.canOperateThread;
  const stop = questionStopControl(props.onStopThread, props.canOperateThread);
  const stopButton = (compact: boolean) =>
    stop ? (
      <ControlPill
        accessibilityLabel={gt({ context: "verb, stops the thread" })`Stop`}
        icon="stop.fill"
        iconNode={
          compact ? (
            <SymbolView name="stop.fill" size={13} tintColorClassName="accent-danger-foreground" />
          ) : undefined
        }
        {...stop}
        className={compact ? "bg-transparent" : undefined}
      />
    ) : null;
  const bar = (
    <View
      onLayout={handleBarLayout}
      pointerEvents={props.collapsed ? "auto" : "none"}
      accessibilityElementsHidden={!props.collapsed}
      importantForAccessibility={props.collapsed ? "auto" : "no-hide-descendants"}
      className="flex-row items-center justify-center gap-2"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${plural(
          { count },
          {
            one: part`Expand user input, ${{ count }} question`,
            other: part`Expand user input, ${{ count }} questions`,
          },
        )}`}
        onPress={props.onToggleCollapsed}
        className="min-h-[44px] shrink justify-center active:opacity-70"
      >
        <Chip
          glass
          colorScheme={colorScheme}
          label={gt`${plural({ count }, { one: part`${{ count }} question`, other: part`${{ count }} questions` })}`}
          trailingIcon="chevron.up"
        />
      </Pressable>
      {stopButton(true)}
    </View>
  );
  const card = (
    <Animated.View
      onLayout={handleCardLayout}
      pointerEvents={props.collapsed ? "none" : "auto"}
      accessibilityElementsHidden={props.collapsed}
      importantForAccessibility={props.collapsed ? "no-hide-descendants" : "auto"}
      className="overflow-hidden gap-2.5 rounded-[20px] border border-border bg-card-alt p-4"
      style={cardAnimatedStyle}
    >
      {multipleQuestions ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2">
          <Text className="font-sans text-xs text-foreground-muted">
            {pendingUserInputStepLabel(questionIndex + 1, questionCount, m)}
          </Text>
          <Button
            label={gt`All questions`}
            size={questionStepperActionSize}
            tone={overview ? "secondary" : "text"}
            onPress={() => setShowOverview(!overview)}
          />
        </View>
      ) : null}
      <ScrollView
        key={overview ? "overview" : activeStep.key}
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5 pb-1"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator
        style={{ flexShrink: 1 }}
      >
        {multipleQuestions && !overview ? (
          <View className="flex-row flex-wrap items-center">
            {steps.map((step, index) => {
              const state = status[index]?.state;
              return (
                <Pressable
                  key={step.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: index === questionIndex }}
                  accessibilityLabel={`${pendingUserInputStepLabel(index + 1, questionCount, m)} · ${status[index]?.label}`}
                  onPress={() => jump(index)}
                  className={cn(questionStepClass, step.questionIndex === 0 && index > 0 && "ml-2")}
                >
                  <View
                    className={cn(
                      "h-5 w-5 items-center justify-center rounded-full border",
                      index === questionIndex ? "border-primary" : "border-transparent",
                    )}
                  >
                    <View
                      className={cn(
                        "h-2 w-2 rounded-full border",
                        state === "answered"
                          ? "border-primary bg-primary"
                          : state === "skipped"
                            ? "border-dashed border-foreground-muted"
                            : "border-foreground-muted bg-input",
                      )}
                    />
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {overview ? (
          <View>
            {steps.map((step, index) => (
              <View key={step.key}>
                {step.questionIndex === 0 ? (
                  <Text
                    numberOfLines={1}
                    className="mb-1 mt-2 font-t3-bold text-xs text-foreground-muted"
                  >
                    {pendingUserInputGroupLabel(step, m)}
                  </Text>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: index === questionIndex }}
                  onPress={() => jump(index)}
                  className="min-h-11 flex-row items-center gap-2 rounded-md px-2 active:bg-subtle"
                >
                  <Text className="min-w-5 font-sans text-xs text-foreground-muted">
                    {index + 1}
                  </Text>
                  <Text
                    numberOfLines={1}
                    className="min-w-0 flex-1 font-sans text-sm text-foreground"
                  >
                    {questionPlainText(step.question.question)}
                  </Text>
                  <Text
                    numberOfLines={1}
                    className="max-w-[33%] font-sans text-xs text-foreground-muted"
                  >
                    {status[index]?.label}
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : (
          <>
            {!canRespond ? (
              <Text className="font-sans text-sm leading-5 text-foreground-muted">
                <T>
                  The provider process for this request is no longer available. Interrupt or restart
                  the run to continue.
                </T>
              </Text>
            ) : null}
            <View className="gap-2 pt-1">
              {prompt.context ? (
                <QuestionText markdown={prompt.context} {...markdownProps} />
              ) : null}
              <QuestionText markdown={question.question} {...markdownProps} />
              {headerCardLabel ||
              (question.header.trim() && question.header.trim() !== question.question.trim()) ? (
                <Text
                  textRole="footnote"
                  className="font-t3-medium text-foreground-secondary"
                  style={proseDirectionStyle(question.header, setDirection)}
                >
                  {question.header}
                  {headerCardLabel ? " · " + headerCardLabel : ""}
                </Text>
              ) : null}
              {question.multiSelect ? (
                <Text textRole="footnote" className="text-foreground-secondary">
                  <T>Select all that apply</T>
                </Text>
              ) : null}
              <ListSection>
                {question.options.map((option, index) => {
                  const optionValue = option.value ?? option.label.trim();
                  const selected = isPendingUserInputOptionSelected(question, draft, optionValue);
                  const description =
                    option.description !== option.label ? option.description : undefined;
                  return (
                    <View
                      key={optionValue}
                      className={index > 0 ? "border-t border-border-subtle" : undefined}
                    >
                      <Pressable
                        accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: selected, disabled: responseDisabled }}
                        disabled={responseDisabled}
                        className={cn(
                          "min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-subtle",
                          responseDisabled && "opacity-45",
                        )}
                        onPress={() => {
                          if (!props.onSelectOption(prompt.requestId, question, optionValue))
                            return;
                          const next = steps[questionIndex + 1];
                          if (!question.multiSelect && next) {
                            setNavigation((current) => ({
                              ...current,
                              active: { key: next.key, requestId: next.card.requestId },
                            }));
                          }
                        }}
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            textRole="body"
                            style={proseDirectionStyle(option.label, setDirection)}
                          >
                            {option.label}
                          </Text>
                          {description ? (
                            <Text
                              textRole="footnote"
                              className="text-foreground-secondary"
                              style={proseDirectionStyle(description, setDirection)}
                            >
                              {description}
                            </Text>
                          ) : null}
                        </View>
                        <View
                          accessibilityElementsHidden
                          importantForAccessibility="no-hide-descendants"
                          className="size-6 items-center justify-center"
                        >
                          {selected ? (
                            <SymbolView
                              name="checkmark"
                              size={18}
                              tintColorClassName="accent-primary-text"
                              type="monochrome"
                              weight="semibold"
                            />
                          ) : null}
                        </View>
                      </Pressable>
                      {option.preview ? (
                        <View className="px-4 pb-3">
                          <QuestionText markdown={option.preview} {...markdownProps} />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </ListSection>
              {question.allowCustomAnswer !== false ? (
                <QuestionAttachments
                  key={activeStep.key}
                  requestId={prompt.requestId}
                  question={question}
                  questions={prompt.questions}
                  disabled={responseDisabled}
                  value={draft?.customAnswer ?? ""}
                  onChangeText={(value) =>
                    props.onChangeCustomAnswer(prompt.requestId, question.id, value)
                  }
                  onInputFocusChange={props.onInputFocusChange}
                />
              ) : null}
            </View>
          </>
        )}
        {multipleQuestions ? (
          <>
            <View className="flex-row flex-wrap items-center justify-between gap-2 pt-1">
              <View className="flex-row items-center gap-1">
                <ControlPill
                  accessibilityLabel={gt`Previous question`}
                  icon={setDirection === "rtl" ? "chevron.right" : "chevron.left"}
                  disabled={questionIndex === 0}
                  onPress={() => jump(questionIndex - 1)}
                />
                <ControlPill
                  accessibilityLabel={gt`Next question`}
                  icon={setDirection === "rtl" ? "chevron.left" : "chevron.right"}
                  disabled={questionIndex === questionCount - 1}
                  onPress={() => jump(questionIndex + 1)}
                />
              </View>
              <View className="min-w-0 flex-1 flex-row flex-wrap items-center justify-end gap-2">
                {pendingUserInputSendHints(responsePlan, m).map(({ key, text }) => (
                  <Text
                    key={key}
                    className="min-w-0 shrink font-sans text-xs text-foreground-muted"
                  >
                    {text}
                  </Text>
                ))}
                <Button
                  label={pendingUserInputSendLabel(responsePlan.answerCount, m)}
                  size="compact"
                  tone={submitEnabled ? "primary" : "secondary"}
                  disabled={!submitEnabled || responsePlan.answerCount === 0}
                  onPress={() => void props.onSubmit()}
                />
              </View>
            </View>
            {canDismissAll ? (
              <Button
                label={gt`Dismiss all`}
                size={questionStepperActionSize}
                icon="xmark"
                tone="text"
                disabled={isResponding || !props.canOperateThread}
                onPress={() => void props.onDismiss()}
              />
            ) : null}
          </>
        ) : null}
      </ScrollView>
      <View className="flex-row items-center gap-3">
        <ControlPill
          accessibilityLabel={gt`Collapse user input`}
          icon="chevron.down"
          onPress={props.onToggleCollapsed}
        />
        {!multipleQuestions ? (
          <View className="min-w-0 flex-1">
            <Button
              label={gt`Submit answers`}
              fullWidth
              tone={submitEnabled ? "primary" : "secondary"}
              disabled={!submitEnabled}
              onPress={() => void props.onSubmit()}
            />
          </View>
        ) : (
          <View className="flex-1" />
        )}
        {stopButton(false)}
      </View>
      {prompt.dismissible && !canDismissAll ? (
        <Button
          label={gt`Dismiss without answering`}
          tone="text"
          disabled={isResponding}
          onPress={() => void props.onDismiss(prompt.requestId)}
        />
      ) : null}
      {!props.canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-tertiary">
          <T>This connection cannot submit answers.</T>
        </Text>
      ) : null}
    </Animated.View>
  );
  return (
    <Animated.View
      className="relative"
      style={Platform.OS === "android" ? androidBoundsStyle : undefined}
      onLayout={props.onLayout}
    >
      {bar}
      <Animated.View
        pointerEvents={props.collapsed ? "none" : "box-none"}
        className="absolute inset-x-0 bottom-0 justify-end overflow-hidden"
        style={overlayHeightStyle}
      >
        {card}
      </Animated.View>
    </Animated.View>
  );
}
