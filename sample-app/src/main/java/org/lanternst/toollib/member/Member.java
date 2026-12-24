package org.lanternst.toollib.member;

import java.time.LocalDate;

public record Member(long id, String name, LocalDate joinedOn) {
}
