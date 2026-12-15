import type { BootSlice } from "./boot";
import type { CurationSlice } from "./curation";
import type { HistorySlice } from "./history";
import type { OpenSlice } from "./open";
import type { PickerSlice } from "./picker";
import type { PostingSlice } from "./posting";
import type { ProgressSlice } from "./progress";
import type { TabsSlice } from "./tabs";
import type { WalkthroughSlice } from "./walkthrough";
import type { WriteBackSlice } from "./write-back";

export type ReviewState = BootSlice &
  TabsSlice &
  OpenSlice &
  PickerSlice &
  ProgressSlice &
  CurationSlice &
  WalkthroughSlice &
  HistorySlice &
  PostingSlice &
  WriteBackSlice;
