// Icons that framework starters ship, so an app that never changed its
// favicon or app icon doesn't show the Next.js, Vite, React, Expo, Flutter,
// Capacitor, React Native, SvelteKit or T3 logo as its own (lib/identity.mjs).
//
// The first 16 hex characters of each file's SHA-256, taken from the image
// files in the published starter packages: create-next-app 13-16,
// create-vite 2-9, cra-template(-typescript), expo-template-blank,
// -blank-typescript, -tabs and -default (SDK 44-58), create-t3-app 6-7,
// create-svelte 2-7 and sv, @capacitor/cli 3-8 (its Android and iOS
// templates), @react-native-community/template 0.85-0.88 and react-native
// 0.73, and Flutter's flutter_template_images 1-5.
const HASHES = `
0149e38503fe5f52 015a72aeb24c1166 0166fc333074c373 03a765c216cdbb64 03d6d6da2545d3b3 119462bb78eb240a
123b04bc6a1241b3 170db615e9523205 17e50649ce0babbf 19be171481dc71a0 1b54913b3a0acc3e 1e518bcf40be7b8c
1ea8d62ee9f90811 1ee4cd9ff371dcb2 21304a0c9b00da6a 21c5a07df9017d97 224b7636b15e6728 24272cdaeff82cc5
27b060a757a29038 27ed3603010ebc27 2846e1a703e51979 29e4777e319de3ee 2b67812c325c199a 2b8ad2d33455a8f7
2f3e43801df70ebe 31971339f97ed2fc 32baa10d2632a441 330f15a88a5b7cb1 35ef61ed53b323ae 363a569beb72e8b0
381ec48ab11d4d2b 3829632ec7d49522 3d10f7da6c603178 3fa5cd757b418e18 405ba663ae6f9d1f 40911a0092286868
41c7d42f6e61f8fe 4209a49e44a92ec4 43901f8c744e5434 48177e6fc4ded13c 4a748afd443918bb 4a82bc1e99235762
4bc7b0c5db18749e 5146ed79b486cb9e 520d05f978a15ba0 5532db34f1c52841 55995dfad6ecb494 58e78a618778926b
5bacd97a1b41e441 5be21acd42eb7b89 5c16f64d7e77fb23 5d7e5bdf01b93802 5dee24dc104ac76d 5f4c0a732b6325bf
6000b0e9b0b05b3f 61bc9a161de58248 6371fc2c12e33ad2 644768c4aaeb4767 6aee06cdcab6b2ae 6c300099eb59ca6c
6f88083b8166cc55 6fadc0937073f3b7 72b71c3581ca3b5a 74c64047eb557b13 76a711abce59d3bd 7770183009e91411
7a0dd11e373830a5 7a667804bb80a6a4 7c61c42fc7b657d9 81aba87b5b711b89 8247d79a2b31328f 83618713e523a5ef
836c918cb613249e 840bed5cc8703115 84ff9bc669ee64ef 87cb2f2ffe992652 87df40b8fbb4afb4 881ffbcaafc212e4
8dac53799104214c 97f89bf12dcb67bc 98ecd307148f2b3a 9e3d0315a33c6799 9ea4f4da7050c0cc 9ff27328b6916b7f
a39f39b750325270 a4e030697a7571b3 a73c72e176849c82 a9b21eb6f4271385 ab93096331e7cd8e ad117d20fd819f4e
aff7b6b455eda269 b45fa506195cfcde b614b9bf18392595 b9ad02cf6576a04d bbd98a3f3c12d090 bd24fd383253bf8d
bfc7811502176a80 bfcc1b0fa931b14b c18bcf5a7a25fc1d c28fdd2a4f31e2dc c386396ec70db360 c6e6d3b215ae744a
c8dae599cd2c134a cab10a0d391ec5bc cd84e02a5d542a3e ceeac38434be7a3b d2c842e22a9f4ec9 d35dbfff175b83c1
d72399d381486765 d7d9227f0fe5bfb4 d9ba28c5e93aea3c db74ab0b78338c1f ded7aabf6a56b694 e2dea1c2d20929d8
e36eca06b2440748 e372ec23ad6262e2 e45b2f008f0a40c1 e677d701ffe4af7b e77c5045bfdb6f4b ea14a66622dd74b8
eb3a34b13632e0cb ecc203fbd1d0b912 ed346eb1e3f0280f eef20f25fb1477d8 effd2c3807e6533e f081337b2fee635b
f46ec64c28ae355c f6ead1af17acc3f5 fa600be9ad2f869c fb139c2dee362ebf fb9aa59af704b52b fe5b397975e7cb70
ff353c7efadbd379
`;

export const STARTER_ICONS = new Set(HASHES.split(/\s+/).filter(Boolean));
