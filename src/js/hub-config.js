/* Settings of this hub as a whole, in one place, for whoever runs a copy of it.

   maxBufferMB: the largest trajectory a member may upload, in MB of int16 positions
   (6 bytes per atom and frame). It is a default, not a property of the format: 20 MB
   keeps a scene downloadable in a few seconds on an ordinary connection or a headset,
   and a group's uploads within the free quota of the hosting. The admin can raise it
   for one member on /manage (the member's `maxMB`). Firestore cuts a buffer into at
   most 1000 pieces of 0.9 MB (see firestore.rules), which bounds any raised limit. */
export const HUB = {
  maxBufferMB: 20,
  maxRaisedMB: 900
};

/* the limit in MB for a member record (or none): the member's own when the admin set one */
export const uploadLimitMB = member => {
  const own = member && Number(member.maxMB);
  return own > 0 ? Math.min(own, HUB.maxRaisedMB) : HUB.maxBufferMB;
};
