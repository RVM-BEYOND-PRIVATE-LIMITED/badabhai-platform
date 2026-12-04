/// #3126 — claims the "Your RVM Campus profile is now linked" notice once per
/// app launch, per link.
///
/// The link itself is a server fact (`linked_at`); the notice is a UI moment.
/// The shell remounts inside one launch (root routes dispose it), so without
/// this memory the notice would repeat on every return to the tabs. Keying on
/// the exact `linked_at` value means a NEW link later still announces itself,
/// while the same link is announced once.
class StudentMoveNoticeGate {
  final Set<String> _shown = <String>{};

  /// True the first time this launch sees [linkedAt]. An empty value is never
  /// claimed (there is nothing to announce).
  bool claim(String linkedAt) {
    if (linkedAt.isEmpty) return false;
    return _shown.add(linkedAt);
  }
}
