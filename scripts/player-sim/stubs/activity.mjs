let activity = "visible";
export const getActivity = () => activity;
export const setActivity = (next) => { activity = next; };
export const subscribeActivity = () => () => {};
