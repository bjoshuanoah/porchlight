// PORCH-308: the ONE trainable registry surface — the merge ruling of record
// (Brian, Work Review, Nov 28, 2026): "People, Things, and Watchlists merge
// into ONE trainable registry surface: people, things, and stuff train
// together exactly the same way." One heading over the one store shape
// (packages/recognition), the one matching discipline, and the one
// /api/recognition plane: the recognition switch at the registry head, the
// Faces and Vehicles entries, the trainable Things classes, the same few-shot
// path, correction loop, purge law, and export. The sections' enrollment and
// training handlers stay the People and Watchlists screens' OWN state
// machines — this surface composes them; the merge duplicates nothing. There
// is no separate Watchlist surface anywhere after this merge: the trained
// classes ARE the Things section of this registry.
import React from "react";
import { Box, Typography } from "@mui/material";
import { HEADING } from "./people-model.js";
import { People } from "./people.jsx";
import { Watchlists } from "./watchlists.jsx";

/** The merged registry screen. One deep link per shell
 * (/settings/home/registry, /security/registry); the retired standalone
 * people/watchlist deep links land here (main.jsx resolves them). */
export function Registry({ data, actions }) {
  return (
    <>
      <Box sx={{ maxWidth: 760, mx: "auto", px: { xs: 2, sm: 3 }, pt: { xs: 2, sm: 3 } }}>
        <Typography variant="h4" sx={{ mb: 0.5 }}>{HEADING}</Typography>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          One trainable registry: people, vehicles, and things, taught together on this hub and owned by you. Faces
          and vehicles enroll with photos; things train from a handful of example photos; recognized identities and
          trained classes annotate events and visits with the confidence shown, and uncertain matches say
          "looks like", never a bare name.
        </Typography>
      </Box>
      <People data={data} actions={actions} />
      <Watchlists data={data} actions={actions} />
    </>
  );
}

export default Registry;
